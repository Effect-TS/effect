import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { Clock, Effect, Fiber, FileSystem, Latch, Layer, Schema } from "effect"
import * as PersistedQueueTest from "effect-test/persistence/PersistedQueueTest"
import { PersistedQueue } from "effect/persistence"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"

const ClientLayer = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const dir = yield* fs.makeTempDirectoryScoped()
  return SqliteClient.layer({
    filename: dir + "/test.db"
  })
}).pipe(
  Layer.unwrap,
  Layer.provide(NodeFileSystem.layer)
)

PersistedQueueTest.suite(
  "sql-sqlite-node",
  PersistedQueue.layerStoreSql().pipe(Layer.provide(ClientLayer)),
  { nonDeliveryWait: "250 millis" }
)

it.effect("parks lock refresh while idle and keeps fixed cadence while elements are held", () =>
  Effect.gen(function*() {
    const clock = yield* Clock.Clock
    let sleeps = 0
    const countingClock: Clock.Clock = {
      ...clock,
      sleep: (duration) =>
        Effect.suspend(() => {
          sleeps++
          return clock.sleep(duration)
        })
    }

    const sql = (yield* SqlClient.SqlClient).withoutTransforms()
    const store = yield* PersistedQueue.makeStoreSql({
      tableName: "effect_queue_idle_refresh",
      pollInterval: "10 millis",
      lockRefreshInterval: "30 seconds"
    }).pipe(Effect.provideService(Clock.Clock, countingClock))
    const factory = yield* PersistedQueue.makeFactory.pipe(
      Effect.provideService(PersistedQueue.PersistedQueueStore, store)
    )
    const queue = yield* factory.make({ name: "idle-refresh", schema: Schema.String })
    const expireLock = sql`UPDATE effect_queue_idle_refresh SET acquired_at = '2000-01-01 00:00:00'`
    const liveLocks = sql`SELECT id FROM effect_queue_idle_refresh WHERE acquired_at > '2000-01-01 00:00:00'`

    yield* TestClock.adjust("1 day")
    assert.strictEqual(sleeps, 0)

    // A short-lived element settling before the first refresh must leave the loop parked.
    yield* queue.offer("quick", { id: "quick-1" })
    const quick = yield* queue.take(Effect.succeed).pipe(Effect.timeout("5 seconds"), TestClock.withLive)
    assert.strictEqual(quick, "quick")
    yield* TestClock.adjust("1 minute")
    sleeps = 0
    yield* TestClock.adjust("1 day")
    assert.strictEqual(sleeps, 0)

    // A held element wakes the refresh loop, renews locks, and parks again after completion.
    yield* queue.offer("held", { id: "held-1" })
    const taken = Latch.makeUnsafe()
    const release = Latch.makeUnsafe()
    const worker = yield* queue.take(() => Effect.andThen(taken.open, release.await)).pipe(Effect.forkScoped)
    yield* taken.await.pipe(Effect.timeout("5 seconds"), TestClock.withLive)

    yield* expireLock
    yield* TestClock.adjust("30 seconds")
    assert.strictEqual((yield* liveLocks).length, 1)

    yield* release.open
    yield* Fiber.join(worker)
    yield* TestClock.adjust("1 minute")
    sleeps = 0
    yield* TestClock.adjust("1 day")
    assert.strictEqual(sleeps, 0)
  }).pipe(Effect.scoped, Effect.provide(ClientLayer)))
