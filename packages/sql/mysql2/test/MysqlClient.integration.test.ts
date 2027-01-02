import { MysqlClient } from "@effect/sql-mysql2"
import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit, Fiber, Latch, Layer, Stream } from "effect"
import * as Arr from "effect/Array"
import * as Reactivity from "effect/reactivity/Reactivity"
import * as Scheduler from "effect/Scheduler"
import { SqlClient } from "effect/sql"
import * as Mysql from "mysql2"
import { EventEmitter } from "node:events"
import { Readable } from "node:stream"
import { vi } from "vitest"

import { MysqlDatabase } from "./utils.ts"

vi.mock("mysql2", { spy: true })

describe("MysqlClient", () => {
  it.effect("stream returns same rows as direct execution", () =>
    Effect.gen(function*() {
      const sql = yield* MysqlClient.MysqlClient

      yield* sql`DROP TABLE IF EXISTS stream_regression_test`
      yield* sql`CREATE TABLE stream_regression_test (id INT PRIMARY KEY AUTO_INCREMENT, value VARCHAR(255))`

      const testData = Array.from({ length: 100 }, (_, i) => ({ value: `row_${i}` }))
      assert(Arr.isArrayNonEmpty(testData))
      yield* sql`INSERT INTO stream_regression_test ${sql.insert(testData)}`

      const directResults = yield* sql`SELECT * FROM stream_regression_test`

      const streamResults = yield* Stream.runCollect(
        sql`SELECT * FROM stream_regression_test`.stream
      )

      yield* sql`DROP TABLE stream_regression_test`

      assert.strictEqual(
        streamResults.length,
        directResults.length,
        `Stream returned ${streamResults.length} rows, expected ${directResults.length}`
      )
    }).pipe(Effect.provide(MysqlDatabase.layerClient)), { timeout: 60_000 })

  it.effect(
    "starts a transaction at the isolation level of a SET TRANSACTION BeginTransaction",
    () =>
      Effect.gen(function*() {
        const database = yield* MysqlDatabase
        const sql = yield* SqlClient.SqlClient
        yield* sql`CREATE TABLE begin_statement (value VARCHAR(32))`
        yield* Effect.gen(function*() {
          // one connection, so the transaction can't run on another session
          const tx = yield* SqlClient.SqlClient
          const count = Effect.map(
            tx<{ n: number }>`SELECT COUNT(*) AS n FROM begin_statement`,
            ([row]) => Number(row.n)
          )
          const sawConcurrentCommit = yield* Effect.gen(function*() {
            yield* tx`INSERT INTO begin_statement VALUES ('rolled back')`
            const before = yield* count
            yield* sql`INSERT INTO begin_statement VALUES ('committed')`
            return yield* Effect.fail((yield* count) > before)
          }).pipe(
            tx.withTransaction,
            Effect.provideService(SqlClient.BeginTransaction, "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"),
            Effect.flip
          )
          // READ COMMITTED, where MySQL's default REPEATABLE READ would not see it
          assert.isTrue(sawConcurrentCommit)
        }).pipe(Effect.provide(MysqlClient.layer({
          url: database.url,
          maxConnections: 1
        })))
        // the failure rolled back the transaction's own insert
        assert.deepStrictEqual(yield* sql`SELECT value FROM begin_statement`, [{ value: "committed" }])
      }).pipe(Effect.provide(MysqlDatabase.client.pipe(Layer.provideMerge(MysqlDatabase.layer)))),
    { timeout: 60_000 }
  )

  it.live("fails a stream in a transaction when its connection is lost", () =>
    Effect.gen(function*() {
      const database = yield* MysqlDatabase
      const sql = yield* SqlClient.SqlClient
      const other = yield* MysqlClient.make({ url: database.url }).pipe(Effect.provide(Reactivity.layer))
      const error = yield* Effect.gen(function*() {
        const [{ id }] = yield* sql<{ id: number }>`SELECT CONNECTION_ID() AS id`
        // The first rows arrive while the server is still busy with the rest.
        yield* sql`
          WITH RECURSIVE seq (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 100000)
          SELECT /*+ SET_VAR(cte_max_recursion_depth = 100000) */ n, IF(n = 100000, SLEEP(40), 0) AS slept FROM seq
        `.stream.pipe(
          Stream.mapEffect((row) => row.n === 1 ? Effect.asVoid(other.unsafe(`KILL ${id}`)) : Effect.void),
          Stream.runDrain
        )
      }).pipe(sql.withTransaction, Effect.timeout("20 seconds"), Effect.flip)
      assert(error._tag === "SqlError")
      assert.strictEqual(error.reason._tag, "ConnectionError")
      assert.deepStrictEqual(yield* sql`SELECT 1 AS value`, [{ value: 1 }])
    }).pipe(Effect.provide(MysqlDatabase.client.pipe(Layer.provideMerge(MysqlDatabase.layer)))), { timeout: 60_000 })

  it.live("fails a stream on a connection that is already closed", () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const conn = yield* sql.reserve
      const [{ id }] = yield* conn.executeUnprepared("SELECT CONNECTION_ID() AS id", [], undefined)
      yield* sql.unsafe(`KILL ${id}`)
      yield* Effect.sleep("200 millis")
      const error = yield* conn.executeStream("SELECT 1", [], undefined).pipe(Stream.runDrain, Effect.flip)
      assert.strictEqual(error.reason._tag, "ConnectionError")
    }).pipe(Effect.scoped, Effect.provide(MysqlDatabase.layerClient)), { timeout: 60_000 })

  it.live("delivers a result that was received before the connection was lost", () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      // Which packets are held back when the connection closes depends on the
      // size of the result.
      yield* Effect.forEach([600, 700, 800, 900, 1000], (size) =>
        Effect.gen(function*() {
          const conn = yield* sql.reserve
          const [{ id }] = yield* conn.executeUnprepared("SELECT CONNECTION_ID() AS id", [], undefined)
          const isIdle = sql<{ idle: number }>`
            SELECT COMMAND = 'Sleep' AS idle FROM information_schema.processlist WHERE ID = ${id}
          `.pipe(Effect.map(([row]) => row.idle === 1))
          const closeWhenSent = isIdle.pipe(
            Effect.delay("50 millis"),
            Effect.repeat({ until: (idle) => idle }),
            Effect.andThen(sql.unsafe(`KILL ${id}`)),
            Effect.andThen(Effect.sleep("300 millis"))
          )
          let received = 0
          yield* conn.executeStream(
            `WITH RECURSIVE seq (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < ${size})
             SELECT n, REPEAT('x', 190) AS value FROM seq`,
            [],
            undefined
          ).pipe(Stream.runForEach(() => ++received === 1 ? closeWhenSent : Effect.void))
          assert.strictEqual(received, size)
        }).pipe(Effect.scoped), { concurrency: "unbounded", discard: true })
    }).pipe(Effect.provide(MysqlDatabase.layerClient)), { timeout: 60_000 })

  it.live(
    "does not reuse a connection after a stream fails because the server closes it",
    () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const connectionId = Effect.map(sql<{ id: number }>`SELECT CONNECTION_ID() AS id`, ([row]) => row.id)
        let id = 0
        const error = yield* Effect.gen(function*() {
          id = yield* connectionId
          // ER_SERVER_SHUTDOWN
          yield* Stream.runDrain(sql`SIGNAL SQLSTATE '08S01' SET MYSQL_ERRNO = 1053`.stream)
        }).pipe(sql.withTransaction, Effect.flip)
        assert(error._tag === "SqlError")
        assert.strictEqual(error.reason._tag, "ConnectionError")
        assert.notStrictEqual(yield* connectionId, id)
      }).pipe(
        Effect.provide(MysqlDatabase.clientWith({ maxConnections: 1 }).pipe(Layer.provide(MysqlDatabase.layer)))
      ),
    { timeout: 60_000 }
  )

  it.effect("leaves no listeners on a connection after streaming", () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const reserved = yield* sql.reserve
      const conn = (reserved as unknown as { readonly conn: EventEmitter }).conn
      const before = conn.listenerCount("error")
      yield* Stream.runDrain(reserved.executeStream("SELECT 1", [], undefined))
      yield* Effect.flip(Stream.runDrain(reserved.executeStream("SELECT missing", [], undefined)))
      assert.strictEqual(conn.listenerCount("error"), before)
    }).pipe(Effect.scoped, Effect.provide(MysqlDatabase.layerClient)), { timeout: 60_000 })

  // These replace mysql2's pool with fakes through one-shot mocks, so they
  // must not run alongside each other.
  describe("with a fake mysql2 pool", { concurrent: false }, () => {
    it.effect("uses query when prepared statements are disabled", () =>
      Effect.gen(function*() {
        const calls: Array<"execute" | "query"> = []
        const query = (options: string | object, callback: (cause: null, rows?: Array<unknown>) => void) => {
          if (typeof options !== "string") {
            calls.push("query")
          }
          callback(null, [])
        }
        const conn = {
          threadId: 1,
          query,
          execute: (_options: object, callback: (cause: null, rows: Array<unknown>) => void) => {
            calls.push("execute")
            callback(null, [])
          },
          release: () => {}
        }
        vi.mocked(Mysql.createPool).mockReturnValueOnce({
          query,
          getConnection: (callback: (cause: null, conn: unknown) => void) => callback(null, conn),
          end: (callback: () => void) => callback()
        } as unknown as Mysql.Pool)

        yield* Effect.gen(function*() {
          const sql = yield* MysqlClient.MysqlClient
          yield* sql`SELECT ${1}`
          yield* sql`SELECT ${1}`.values
          yield* sql.unsafe("SELECT ?", [1]).raw
        }).pipe(Effect.provide(MysqlClient.layer({ disablePreparedStatements: true })))

        assert.deepStrictEqual(calls, ["query", "query", "query"])
      }))

    it.live(
      "keeps the connection when a cancelled stream settles before its kill is registered",
      () =>
        Effect.gen(function*() {
          // The yield budget decides where the fiber yields. Small budgets put a
          // yield between deciding to cancel the stream's statement and
          // registering for its settlement, which is where the statement ends.
          for (const maxOpsBeforeYield of [3, 4, 5, 6, 7, 8]) {
            const log = yield* cancelSettlingStream(maxOpsBeforeYield)
            // A kill that reaches the server while the queued statement runs
            // interrupts that statement instead.
            const kill = log.indexOf("kill 7")
            assert.isTrue(
              kill === -1 || kill < log.indexOf("start SELECT 2 AS value"),
              `budget ${maxOpsBeforeYield}: ${log.join(", ")}`
            )
            assert.notInclude(log, "connection destroyed", `budget ${maxOpsBeforeYield}`)
          }
        }),
      { timeout: 60_000 }
    )

    it.live("kills a stream's statement when interrupted before the first row", () =>
      Effect.gen(function*() {
        // As above, small budgets put a yield right after the statement starts,
        // which is where the stream is interrupted.
        for (const maxOpsBeforeYield of [3, 4, 5, 6, 7, 8]) {
          const log = yield* interruptStreamSetup(maxOpsBeforeYield)
          // The connection is only reused once the streamed statement has ended.
          const end = log.indexOf("stream end")
          assert.isTrue(
            end !== -1 && end < log.indexOf("start SELECT 2 AS value"),
            `budget ${maxOpsBeforeYield}: ${log.join(", ")}`
          )
        }
      }), { timeout: 60_000 })

    it.live("gives a shared connection back when the kill connection cannot be created", () =>
      Effect.gen(function*() {
        const log: Array<string> = []
        const command = Object.assign(new EventEmitter(), {
          stream: () => {
            // Unless it is killed, the statement ends on its own after 100 ms.
            setTimeout(() => command.emit("end"), 100)
            return new Readable({ objectMode: true, read() {} })
          }
        })
        // mysql2 calls a configured `stream` factory while constructing the
        // connection, so creating the kill connection can throw synchronously.
        mockPool(log, command, {
          kill: () => {
            throw new Error("SSH tunnel unavailable")
          }
        })

        yield* withMockClient(Effect.scoped(Effect.gen(function*() {
          const sql = yield* MysqlClient.MysqlClient
          const conn = yield* sql.reserve
          const consumer = yield* conn.executeStream("SELECT 1 AS value", [], undefined).pipe(
            Stream.runDrain,
            Effect.forkChild
          )
          yield* Effect.sleep("20 millis")
          yield* Fiber.interrupt(consumer)
          // The connection may be retired instead of reused, so the statement
          // only has to settle rather than succeed.
          yield* conn.execute("SELECT 2 AS value", [], undefined).pipe(
            Effect.exit,
            Effect.timeout("2 seconds")
          )
        })))
        assert.isTrue(
          log.includes("start SELECT 2 AS value") || log.includes("connection destroyed"),
          log.join(", ")
        )
      }), { timeout: 60_000 })

    it.effect.each([
      { outcome: "rolled back", cleanup: ["ROLLBACK"] },
      { outcome: "rollback failed", cleanup: ["ROLLBACK", "connection destroyed"] },
      { outcome: "BEGIN stalled", cleanup: ["connection destroyed"] }
    ])("releases an interrupted BEGIN safely ($outcome)", ({ outcome, cleanup }) =>
      Effect.gen(function*() {
        yield* Effect.acquireRelease(
          Effect.sync(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })),
          () => Effect.sync(() => vi.useRealTimers())
        )
        const log: Array<string> = []
        const started = Latch.makeUnsafe()
        let answerBegin!: () => void
        mockPool(log, new EventEmitter(), {
          query(sql, callback) {
            log.push(sql)
            if (sql === "BEGIN") {
              answerBegin = () => callback(null, [])
              started.openUnsafe()
            } else {
              callback(outcome === "rollback failed" ? new Error("Rollback failed") : null, [])
            }
          },
          onKill: () => {
            if (outcome !== "BEGIN stalled") answerBegin()
          },
          release: () => log.push("release")
        })

        const exit = yield* withMockClient(Effect.gen(function*() {
          const sql = yield* MysqlClient.MysqlClient
          const transaction = yield* Effect.forkChild(sql.withTransaction(Effect.sync(() => log.push("body"))))
          yield* started.await
          yield* Effect.forkChild(Fiber.interrupt(transaction), { startImmediately: true })
          yield* Effect.yieldNow
          vi.runAllTimers()
          // Unblock a masked BEGIN so a regression fails without hanging.
          if (!log.includes("kill 7")) answerBegin()
          return yield* Fiber.await(transaction)
        }))

        assert.isTrue(
          Exit.isFailure(exit) && (outcome === "rollback failed"
            ? Cause.hasInterrupts(exit.cause)
            : Cause.hasInterruptsOnly(exit.cause))
        )
        assert.deepStrictEqual(log, ["BEGIN", "kill 7", ...cleanup, "release"])
      }))
  })
})

/**
 * Provides a mysql2 pool whose only connection, thread 7, runs streams through
 * `command` and every other statement in 50 ms. Unless `kill` provides the
 * connection for it, a `KILL QUERY` reaches the server 20 ms after it is sent,
 * and then calls `onKill`.
 */
const mockPool = (
  log: Array<string>,
  command: EventEmitter,
  options: {
    readonly onKill?: () => void
    readonly kill?: () => Mysql.Connection
    readonly query?: (sql: string, callback: (cause: Error | null, rows: Array<unknown>) => void) => void
    readonly release?: () => void
  } = {}
) => {
  const { onKill = () => {}, query, release = () => {} } = options
  const conn = {
    threadId: 7,
    on: () => {},
    off: () => {},
    query: (options: string | { sql: string }, ...args: Array<any>) => {
      if (typeof options === "string") return command
      if (query) return query(options.sql, args[args.length - 1])
      args[args.length - 1](null, [])
    },
    execute: (options: { sql: string }, callback: (cause: null, rows: Array<unknown>) => void) => {
      log.push(`start ${options.sql}`)
      setTimeout(() => {
        log.push(`end ${options.sql}`)
        callback(null, [{ value: 2 }])
      }, 50)
    },
    release,
    destroy: () => {
      log.push("connection destroyed")
    }
  }
  vi.mocked(Mysql.createPool).mockReturnValueOnce({
    query: (_sql: string, callback: (cause: null) => void) => callback(null),
    getConnection: (callback: (cause: null, conn: unknown) => void) => callback(null, conn),
    end: (callback: () => void) => callback()
  } as unknown as Mysql.Pool)
  vi.mocked(Mysql.createConnection).mockImplementationOnce(
    options.kill ?? (() =>
      ({
        on: () => {},
        destroy: () => {},
        query: (_sql: string, values: Array<unknown>, callback: () => void) => {
          setTimeout(() => {
            log.push(`kill ${values[0]}`)
            onKill()
            callback()
          }, 20)
        }
      }) as unknown as Mysql.Connection)
  )
}

const withMockClient = <A, E>(effect: Effect.Effect<A, E, MysqlClient.MysqlClient>) =>
  effect.pipe(
    Effect.provide(MysqlClient.layer({})),
    Effect.ensuring(Effect.sync(() => vi.mocked(Mysql.createConnection).mockReset()))
  )

const cancelSettlingStream = Effect.fnUntraced(function*(maxOpsBeforeYield: number) {
  const log: Array<string> = []
  const command = Object.assign(new EventEmitter(), {
    stream: () => {
      const rows = new Readable({ objectMode: true, read() {} })
      rows.push({ value: 1 })
      rows._destroy = (error, callback) => {
        // The statement ends right after the stream is destroyed, before
        // the fiber resumes.
        queueMicrotask(() => {
          log.push("stream end")
          command.emit("end")
        })
        callback(error)
      }
      return rows
    }
  })
  mockPool(log, command)

  yield* withMockClient(Effect.gen(function*() {
    const sql = yield* MysqlClient.MysqlClient
    yield* sql.withTransaction(Effect.gen(function*() {
      let queued: Fiber.Fiber<unknown, unknown> | undefined
      yield* sql`SELECT 1 AS value`.stream.pipe(
        // Queue a statement on the same connection while the stream runs.
        Stream.tap(() =>
          Effect.map(Effect.forkChild(sql`SELECT 2 AS value`, { startImmediately: true }), (fiber) => {
            queued = fiber
          })
        ),
        Stream.take(1),
        Stream.runCollect,
        Effect.provideService(Scheduler.MaxOpsBeforeYield, maxOpsBeforeYield)
      )
      yield* Fiber.join(queued!)
    }))
  }))
  return log
})

const interruptStreamSetup = Effect.fnUntraced(function*(maxOpsBeforeYield: number) {
  const log: Array<string> = []
  let consumer: Fiber.Fiber<unknown, unknown> | undefined
  let ended = false
  const end = () => {
    if (ended) return
    ended = true
    log.push("stream end")
    command.emit("end")
  }
  const command = Object.assign(new EventEmitter(), {
    stream: () => {
      // As soon as the statement has started, interrupt the consumer, which
      // closes the stream, and the stream's setup, which closing the stream
      // would otherwise only reach after the setup resumes. Unless it is
      // killed, the statement ends on its own after 100 ms.
      const setup = Fiber.getCurrent()!
      queueMicrotask(() => {
        setup.interruptUnsafe()
        consumer!.interruptUnsafe()
      })
      setTimeout(end, 100)
      return new Readable({ objectMode: true, read() {} })
    }
  })
  mockPool(log, command, { onKill: end })

  yield* withMockClient(Effect.gen(function*() {
    const sql = yield* MysqlClient.MysqlClient
    yield* sql.withTransaction(Effect.gen(function*() {
      consumer = yield* sql`SELECT 1 AS value`.stream.pipe(
        Stream.runDrain,
        Effect.provideService(Scheduler.MaxOpsBeforeYield, maxOpsBeforeYield),
        Effect.forkChild
      )
      yield* Fiber.await(consumer)
      yield* sql`SELECT 2 AS value`
    }))
  }))
  return log
})
