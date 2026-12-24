import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { assert, it } from "@effect/vitest"
import { Clock, Duration, Effect, Fiber, FileSystem, Latch, Layer, Scheduler, Schema } from "effect"
import * as PersistedQueueTest from "effect-test/persistence/PersistedQueueTest"
import { PersistedQueue } from "effect/persistence"
import { SqlClient, Statement } from "effect/sql"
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

const takeOptions = {
  name: "interrupt-test",
  maxAttempts: 10,
  retryDelay: () => Effect.succeed(Duration.zero)
}

it.effect("an interrupt right after an element is taken releases its claim", () =>
  Effect.gen(function*() {
    const sql = (yield* SqlClient.SqlClient).withoutTransforms()
    const store = yield* PersistedQueue.makeStoreSql()
    const rows = sql<{ acquired_by: string | null; attempts: number }>`SELECT acquired_by, attempts FROM effect_queue`
    yield* store.offer({ name: takeOptions.name, id: "job", element: "job", isCustomId: true })

    // Interrupting the only take while its element is being claimed leaves the
    // element ready for the next take.
    const claiming = Latch.makeUnsafe()
    const claim = Latch.makeUnsafe()
    const first = yield* Effect.scoped(store.take(takeOptions)).pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) =>
        statement.compile()[0].includes("attempts = attempts + 1")
          ? Effect.as(Effect.andThen(claiming.open, claim.await), statement)
          : Effect.succeed(statement)),
      Effect.forkChild
    )
    yield* claiming.await
    yield* Fiber.interrupt(first)
    yield* claim.open
    while ((yield* rows)[0].acquired_by === null) {
      yield* Effect.yieldNow
    }
    yield* Effect.yieldNow

    // the budget makes this take yield once it has the element
    const second = yield* Effect.scoped(store.take(takeOptions)).pipe(
      Effect.provideService(Scheduler.MaxOpsBeforeYield, 22),
      Effect.forkChild({ startImmediately: true })
    )
    yield* Fiber.interrupt(second)
    assert.deepStrictEqual({ ...(yield* rows)[0] }, { acquired_by: null, attempts: 0 })
  }).pipe(Effect.scoped, Effect.provide(ClientLayer)))

it.effect("a take that skipped an unparsable element can be interrupted", () =>
  Effect.gen(function*() {
    const sql = (yield* SqlClient.SqlClient).withoutTransforms()
    const store = yield* PersistedQueue.makeStoreSql()
    yield* store.offer({ name: takeOptions.name, id: "job", element: "job", isCustomId: true })
    yield* sql`UPDATE effect_queue SET element = '{'`

    const fiber = yield* Effect.scoped(store.take(takeOptions)).pipe(Effect.forkScoped)
    while ((yield* sql`SELECT id FROM effect_queue WHERE state = 'failed'`).length === 0) yield* Effect.yieldNow
    yield* Fiber.interrupt(fiber).pipe(Effect.timeout("2 seconds"), TestClock.withLive)
  }).pipe(Effect.scoped, Effect.provide(ClientLayer)))
