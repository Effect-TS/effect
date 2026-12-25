import type { DurableObjectNamespace, DurableObjectState } from "@cloudflare/workers-types"
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient"
import { Effect, Exit, Fiber, Scheduler, Stream } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import * as SqlClient from "effect/sql/SqlClient"

export class TransactionObject {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request) {
    const mode = new URL(request.url).pathname
    const { storage } = this.state
    const client = mode === "/bound"
      ? SqliteClient.layer({ db: storage.sql, transaction: storage.transaction.bind(storage) })
      : SqliteClient.layer({ storage })
    const program = Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE writes (id INTEGER PRIMARY KEY)`
      if (mode === "/concurrent") {
        yield* Effect.forEach(
          [1, 2, 3],
          (id) => sql.withTransaction(Effect.andThen(sql`INSERT INTO writes VALUES (${id})`, Effect.sleep(0))),
          { concurrency: "unbounded", discard: true }
        )
        return { rows: yield* sql`SELECT count(*) AS n FROM writes` }
      }
      if (mode === "/concurrent-clients") {
        const clients = yield* Effect.replicateEffect(SqliteClient.make({ storage }), 4).pipe(
          Effect.provide(Reactivity.layer)
        )
        // Four clients and three kinds of work give every client each kind.
        yield* Effect.forEach(
          Array.from({ length: 12 }, (_, id) => id),
          (id) => {
            const client = clients[id % clients.length]
            const next = clients[(id + 1) % clients.length]
            const insert = client`INSERT INTO writes VALUES (${id})`
            return id % 3 === 0
              ? client.withTransaction(Effect.andThen(insert, Effect.sleep(0)))
              : id % 3 === 1
              ? insert
              // Keeps a cursor open while other statements and transactions run.
              : client`SELECT 1 UNION ALL SELECT 2`.stream.pipe(
                Stream.mapEffect(() => next`SELECT count(*) FROM writes`),
                Stream.runDrain
              )
          },
          { concurrency: "unbounded", discard: true }
        )
        return { rows: yield* sql`SELECT count(*) AS n FROM writes` }
      }
      // Queue an outside timer before the transaction closes the input gate.
      const outside = yield* Effect.forkScoped(sql`SELECT count(*) AS n FROM writes`)
      // Exhaust the operation budget using synchronous SQL, not explicit yieldNow.
      const writes = Effect.forEach(
        Array.from({ length: 64 }, (_, id) => id),
        (id) => sql`INSERT INTO writes VALUES (${id})`,
        { discard: true }
      ).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 32))
      const body = mode === "/nested"
        ? sql.withTransaction(writes)
        : mode === "/rollback"
        ? Effect.andThen(writes, Effect.fail("rollback"))
        : writes
      const exit = yield* Effect.exit(sql.withTransaction(body))
      const outsideRows = yield* Fiber.join(outside)
      const rows = yield* sql`SELECT count(*) AS n FROM writes`
      return { success: Exit.isSuccess(exit), outsideRows, rows }
    }).pipe(Effect.scoped, Effect.provide(client))
    return Response.json(await Effect.runPromise(program))
  }
}

export default {
  fetch(request: Request, env: { TEST: DurableObjectNamespace }) {
    return env.TEST.get(env.TEST.idFromName(new URL(request.url).pathname)).fetch(request.url)
  }
}
