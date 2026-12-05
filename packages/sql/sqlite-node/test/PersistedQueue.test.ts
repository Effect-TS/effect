import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { assert, describe, it } from "@effect/vitest"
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

const withCountingClock = <A, E, R>(
  f: (controls: { readonly getSleeps: () => number; readonly resetSleeps: () => void }) => Effect.Effect<A, E, R>
) =>
  TestClock.testClockWith((testClock) => {
    let sleeps = 0
    const countingClock: TestClock.TestClock = {
      ...testClock,
      sleep: (duration) => {
        sleeps++
        return testClock.sleep(duration)
      }
    }
    return f({
      getSleeps: () => sleeps,
      resetSleeps: () => {
        sleeps = 0
      }
    }).pipe(Effect.provideService(Clock.Clock, countingClock))
  })

describe("sql-sqlite-node idle refreshLocks", () => {
  it.effect("a store holding no element does not wake to refresh locks while time passes", () =>
    withCountingClock(({ getSleeps, resetSleeps }) =>
      Effect.gen(function*() {
        yield* PersistedQueue.PersistedQueueStore
        resetSleeps()
        yield* TestClock.adjust("28 days")
        assert.isAtMost(getSleeps(), 1)
      }).pipe(Effect.provide(PersistedQueue.layerStoreSql().pipe(Layer.provide(ClientLayer))))
    ))

  it.effect(
    "refreshes locks while elements are held and stops waking once idle again",
    () =>
      withCountingClock(({ getSleeps, resetSleeps }) =>
        Effect.gen(function*() {
          const sql = (yield* SqlClient.SqlClient).withoutTransforms()
          const tableName = "effect_queue_idle_refresh"
          const store = yield* PersistedQueue.makeStoreSql({
            tableName,
            pollInterval: "10 millis",
            lockRefreshInterval: "10 seconds"
          })
          const factory = yield* PersistedQueue.makeFactory.pipe(
            Effect.provideService(PersistedQueue.PersistedQueueStore, store)
          )
          const queue = yield* factory.make({ name: tableName, schema: Schema.String })
          const table = sql(tableName)

          yield* queue.offer("job", { id: "job-1" })

          const taken = Latch.makeUnsafe()
          const release = Latch.makeUnsafe()
          const worker = yield* queue.take(() => taken.open.pipe(Effect.andThen(release.await))).pipe(Effect.forkScoped)
          yield* taken.await.pipe(Effect.timeout("5 seconds"), TestClock.withLive)

          // Backdate acquired_at and verify the refresh loop still wakes to renew it.
          yield* sql`UPDATE ${table} SET acquired_at = '2000-01-01 00:00:00'`
          let refreshed = false
          for (let i = 0; i < 10 && !refreshed; i++) {
            yield* TestClock.adjust("10 seconds")
            yield* Effect.sleep("20 millis").pipe(TestClock.withLive)
            const rows = yield* sql`SELECT id FROM ${table} WHERE acquired_at > '2000-01-01 00:00:00'`
            refreshed = rows.length === 1
          }
          assert.isTrue(refreshed)

          // Complete the job, let the mailbox idle out, then verify no idle wakeups over 28 days.
          yield* release.open
          yield* Fiber.await(worker)
          yield* TestClock.adjust("1 minute")
          resetSleeps()
          yield* TestClock.adjust("28 days")
          assert.isAtMost(getSleeps(), 1)
        }).pipe(Effect.provide(ClientLayer))
      ),
    { timeout: 30000 }
  )

  it.effect(
    "does not keep waking after a short-lived element settles before the first refresh",
    () =>
      withCountingClock(({ getSleeps, resetSleeps }) =>
        Effect.gen(function*() {
          const tableName = "effect_queue_short_lived"
          const store = yield* PersistedQueue.makeStoreSql({
            tableName,
            pollInterval: "10 millis",
            lockRefreshInterval: "30 seconds"
          })
          const factory = yield* PersistedQueue.makeFactory.pipe(
            Effect.provideService(PersistedQueue.PersistedQueueStore, store)
          )
          const queue = yield* factory.make({ name: tableName, schema: Schema.String })

          yield* queue.offer("quick", { id: "quick-1" })
          const value = yield* queue.take(Effect.succeed).pipe(Effect.timeout("5 seconds"), TestClock.withLive)
          assert.strictEqual(value, "quick")

          yield* TestClock.adjust("1 minute")
          resetSleeps()
          yield* TestClock.adjust("28 days")
          assert.isAtMost(getSleeps(), 1)
        }).pipe(Effect.provide(ClientLayer))
      ),
    { timeout: 30000 }
  )
})
