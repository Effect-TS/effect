import { assert, it } from "@effect/vitest"
import { Deferred, Effect, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { MysqlDatabase } from "./utils.ts"

// Creates `table` and returns an effect that deadlocks the transaction it runs
// in with another one. The other changes more rows, so InnoDB always rolls back
// the caller's. Running it again succeeds.
const makeDeadlock = Effect.fnUntraced(function*(
  table: string,
  method: "execute" | "stream" | "queued" | "forked" = "execute"
) {
  const sql = yield* SqlClient.SqlClient
  const locks = sql(`${table}_locks`)
  yield* sql`CREATE TABLE ${sql(table)} (id INT PRIMARY KEY)`
  yield* sql`CREATE TABLE ${locks} (id INT PRIMARY KEY, n INT)`
  yield* sql`INSERT INTO ${locks} VALUES (1, 0), (2, 0), (3, 0), (4, 0), (5, 0), (6, 0)`
  const ready = yield* Deferred.make<void>()
  const locked = yield* Deferred.make<void>()
  yield* sql.withTransaction(Effect.gen(function*() {
    yield* sql`UPDATE ${locks} SET n = 1 WHERE id > 1`
    yield* Deferred.succeed(ready, void 0)
    yield* Deferred.await(locked)
    yield* sql`UPDATE ${locks} SET n = 1 WHERE id = 1`
  })).pipe(Effect.forkScoped)
  yield* Deferred.await(ready)
  return Effect.gen(function*() {
    yield* sql`SELECT n FROM ${locks} WHERE id = 1 FOR UPDATE`
    yield* Deferred.succeed(locked, void 0)
    const second = sql`SELECT n FROM ${locks} WHERE id = 2 FOR UPDATE`
    if (method === "queued") {
      // The inserts wait for the connection until the deadlock is reported.
      yield* Effect.all([
        Effect.exit(second),
        Effect.exit(sql`INSERT INTO ${sql(table)} VALUES (3)`),
        Effect.exit(Stream.runDrain(sql`INSERT INTO ${sql(table)} VALUES (4)`.stream))
      ], { concurrency: "unbounded" })
    } else if (method === "forked") {
      yield* Effect.forkDetach(Effect.exit(second), { startImmediately: true })
    } else {
      yield* method === "stream" ? Stream.runDrain(second.stream) : second
    }
  })
})

it.layer(MysqlDatabase.layerClient, { timeout: "90 seconds", excludeTestServices: true })((it) => {
  it.effect.each(
    [
      { table: "caught_then_write", method: "execute", write: true },
      { table: "caught_then_commit", method: "execute", write: false },
      { table: "caught_in_stream", method: "stream", write: false },
      { table: "caught_while_queued", method: "queued", write: false }
    ] as const
  )(
    "fails a transaction that a caught deadlock rolled back: $table",
    ({ method, table, write }) =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const deadlock = yield* makeDeadlock(table, method)
        let notified = false
        const error = yield* sql.withTransaction(Effect.gen(function*() {
          yield* sql.afterCommit(Effect.sync(() => {
            notified = true
          }))
          yield* sql`INSERT INTO ${sql(table)} VALUES (1)`
          yield* Effect.ignore(deadlock)
          if (write) yield* Effect.ignore(sql`INSERT INTO ${sql(table)} VALUES (2)`)
        })).pipe(Effect.flip)

        assert.strictEqual(error.reason._tag, "DeadlockError")
        assert.isFalse(notified)
        assert.deepStrictEqual(yield* sql`SELECT * FROM ${sql(table)}`, [])
      }),
    { timeout: 30_000 }
  )

  it.effect("retries a deadlock from a nested transaction", () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const deadlock = yield* makeDeadlock("nested_deadlock")
      yield* sql`INSERT INTO nested_deadlock VALUES (1)`.pipe(
        Effect.andThen(sql.withTransaction(deadlock)),
        sql.withTransaction,
        Effect.retry({ times: 1, while: (error) => error.reason._tag === "DeadlockError" })
      )
      assert.deepStrictEqual(yield* sql`SELECT * FROM nested_deadlock`, [{ id: 1 }])
    }), { timeout: 30_000 })

  it.effect("keeps the body's error when a deadlock precedes the ROLLBACK", () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const deadlock = yield* makeDeadlock("deadlock_before_rollback", "forked")
      // The ROLLBACK waits for the connection until the deadlock is reported.
      const error = yield* deadlock.pipe(
        Effect.andThen(Effect.fail("boom")),
        sql.withTransaction,
        Effect.flip
      )
      assert.strictEqual(error, "boom")
    }), { timeout: 30_000 })

  it.effect("keeps a reserved connection usable after a deadlock", () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const deadlock = yield* makeDeadlock("reserved_deadlock")
      const conn = yield* sql.reserve
      yield* conn.executeUnprepared("BEGIN", [], undefined)
      const error = yield* deadlock.pipe(
        Effect.provideService(sql.transactionService, [conn, 0]),
        Effect.flip
      )
      assert.strictEqual(error.reason._tag, "DeadlockError")
      yield* conn.executeUnprepared("ROLLBACK", [], undefined)
      assert.deepStrictEqual(yield* conn.executeUnprepared("SELECT 1 AS n", [], undefined), [{ n: 1 }])
    }), { timeout: 30_000 })
})
