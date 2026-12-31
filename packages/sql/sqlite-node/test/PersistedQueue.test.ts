import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { Clock, Effect, Fiber, FileSystem, Latch, Layer, Scheduler, Schema } from "effect"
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

    const expireLock = sql`UPDATE effect_queue SET acquired_at = '2000-01-01 00:00:00'`
    const liveLocks = sql`SELECT id FROM effect_queue WHERE acquired_at > '2000-01-01 00:00:00'`

    yield* TestClock.adjust("1 day")
    assert.strictEqual(sleeps, 0)

    yield* queue.offer("job")
    const taken = Latch.makeUnsafe()
    const release = Latch.makeUnsafe()
    const worker = yield* queue.take(() => Effect.andThen(taken.open, release.await)).pipe(
      Effect.forkScoped
    )
    yield* taken.await.pipe(Effect.timeout("5 seconds"), TestClock.withLive)

    yield* expireLock
    slowNextRefresh = true
    yield* TestClock.adjust("30 seconds")
    assert.strictEqual((yield* liveLocks).length, 1)

    // The 8-second delay must not shift the next refresh past 60 seconds.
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

const MemorySqlLayer = PersistedQueue.layer.pipe(
  Layer.provide(PersistedQueue.layerStoreSql({ pollInterval: "10 millis" })),
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" }))
)

it.live("interrupting take at any step before the handler releases the element", () =>
  Effect.gen(function*() {
    const queue = yield* PersistedQueue.make({ name: "claim-interrupt", schema: Schema.String })
    const base = yield* Scheduler.Scheduler

    yield* queue.offer("warmup")
    yield* queue.take(Effect.succeed)
    yield* queue.offer("job")

    for (let targetOp = 1;; targetOp++) {
      let op = 0
      let reached = false
      const scheduler: Scheduler.Scheduler = {
        executionMode: base.executionMode,
        makeDispatcher: () => base.makeDispatcher(),
        shouldYield: (fiber) => {
          if (++op === targetOp) {
            fiber.interruptUnsafe()
            return true
          }
          return base.shouldYield(fiber)
        }
      }

      const fiber = yield* queue.take(() => {
        reached = true
        return Effect.interrupt
      }).pipe(
        Effect.provideService(Scheduler.Scheduler, scheduler),
        Effect.forkScoped
      )
      yield* Fiber.await(fiber).pipe(Effect.timeout("1 second"))
      if (reached) break
    }

    assert.deepStrictEqual(
      yield* queue.take((value, { attempts }) => Effect.succeed({ value, attempts })).pipe(
        Effect.timeout("1 second")
      ),
      { value: "job", attempts: 1 }
    )
  }).pipe(Effect.scoped, Effect.provide(MemorySqlLayer)))

it.live("a take that skipped an unparsable element can be interrupted", () =>
  Effect.gen(function*() {
    const sql = (yield* SqlClient.SqlClient).withoutTransforms()
    const queue = yield* PersistedQueue.make({ name: "unparsable-interrupt", schema: Schema.String })

    yield* queue.offer("job")
    yield* sql`UPDATE effect_queue SET element = '{'`

    const fiber = yield* queue.take(Effect.succeed).pipe(Effect.forkScoped)
    while ((yield* sql`SELECT id FROM effect_queue WHERE state = 'failed'`).length === 0) {
      yield* Effect.yieldNow
    }
    yield* Effect.forkDetach(Fiber.interrupt(fiber))
    yield* Fiber.await(fiber).pipe(
      Effect.timeout("1 second"),
      Effect.onError(() => Effect.ignore(queue.offer("unblock")))
    )
  }).pipe(Effect.scoped, Effect.provide(MemorySqlLayer)))
