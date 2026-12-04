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

it.effect("does not schedule periodic sleeps while idle and resumes lease refreshes when work arrives", () =>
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
    let slowNextRefresh = false
    const delayedSql: SqlClient.SqlClient = new Proxy(sql, {
      apply(target, thisArg, args) {
        const statement = Reflect.apply(target, thisArg, args)
        if (
          slowNextRefresh &&
          Array.isArray(args[0]) &&
          args[0].some((part: string) => part.includes("SET acquired_at ="))
        ) {
          slowNextRefresh = false
          return Effect.tap(statement, () => Effect.sleep("8 seconds"))
        }
        return statement
      },
      get(target, prop, receiver) {
        return prop === "withoutTransforms" ? () => delayedSql : Reflect.get(target, prop, receiver)
      }
    })
    const store = yield* PersistedQueue.makeStoreSql({ lockRefreshInterval: "30 seconds" }).pipe(
      Effect.provideService(SqlClient.SqlClient, delayedSql),
      Effect.provideService(Clock.Clock, countingClock)
    )
    const factory = yield* PersistedQueue.makeFactory.pipe(
      Effect.provideService(PersistedQueue.PersistedQueueStore, store)
    )
    const queue = yield* factory.make({
      name: "idle-wakeup-test",
      schema: Schema.String
    })

    sleeps = 0
    yield* TestClock.adjust("1 day")
    assert.strictEqual(sleeps, 0)

    yield* queue.offer("job")
    const taken = Latch.makeUnsafe()
    const release = Latch.makeUnsafe()
    const worker = yield* queue.take(() => Effect.andThen(taken.open, release.await)).pipe(
      Effect.forkScoped
    )
    yield* taken.await.pipe(Effect.timeout("5 seconds"), TestClock.withLive)

    yield* sql`UPDATE effect_queue SET acquired_at = '2000-01-01 00:00:00'`
    slowNextRefresh = true
    yield* TestClock.adjust("30 seconds")
    const refreshed = yield* sql`SELECT id FROM effect_queue WHERE acquired_at > '2000-01-01 00:00:00'`
    assert.strictEqual(refreshed.length, 1)

    // Preserves fixed 30s cadence when the previous refresh takes 8s to return
    yield* sql`UPDATE effect_queue SET acquired_at = '2000-01-01 00:00:00'`
    yield* TestClock.adjust("8 seconds")
    yield* TestClock.adjust("22 seconds")
    const refreshedAgain = yield* sql`SELECT id FROM effect_queue WHERE acquired_at > '2000-01-01 00:00:00'`
    assert.strictEqual(refreshedAgain.length, 1)

    yield* release.open
    yield* Fiber.join(worker)
    yield* TestClock.adjust("1 minute")
    sleeps = 0
    yield* TestClock.adjust("1 day")
    assert.strictEqual(sleeps, 0)
  }).pipe(Effect.scoped, Effect.provide(ClientLayer)))
