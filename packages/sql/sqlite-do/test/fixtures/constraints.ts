import type { DurableObjectNamespace, DurableObjectState } from "@cloudflare/workers-types"
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient"
import { Effect } from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import type * as SqlError from "effect/sql/SqlError"

const summarizeReason = (error: SqlError.SqlError) => ({
  tag: error.reason._tag,
  ...(error.reason._tag === "UniqueViolation" ? { constraint: error.reason.constraint } : {}),
  causeIsError: error.reason.cause instanceof Error
})

export class ConstraintObject {
  constructor(private readonly state: DurableObjectState) {}

  async fetch() {
    const program = Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE books (isbn TEXT PRIMARY KEY, title TEXT NOT NULL UNIQUE)`
      yield* sql`INSERT INTO books VALUES ('1', 'Dune')`

      const unique = yield* Effect.flip(sql`INSERT INTO books VALUES ('2', 'Dune')`)
      const notNull = yield* Effect.flip(sql`INSERT INTO books VALUES ('3', NULL)`)
      const primaryKey = yield* Effect.flip(sql`INSERT INTO books VALUES ('1', 'Dune Messiah')`)

      return {
        unique: summarizeReason(unique),
        notNull: summarizeReason(notNull),
        primaryKey: summarizeReason(primaryKey)
      }
    }).pipe(Effect.provide(SqliteClient.layer({ storage: this.state.storage })))
    return Response.json(await Effect.runPromise(program))
  }
}

export default {
  fetch(request: Request, env: { TEST: DurableObjectNamespace }) {
    return env.TEST.get(env.TEST.idFromName("constraints")).fetch(request.url)
  }
}
