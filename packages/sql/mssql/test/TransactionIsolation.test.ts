import { MssqlClient } from "@effect/sql-mssql"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Stream } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import * as SqlClient from "effect/sql/SqlClient"
import type * as SqlConnection from "effect/sql/SqlConnection"
import type * as Tedious from "tedious"
import { vi } from "vitest"

vi.mock("tedious", async (importOriginal) => {
  const original = await importOriginal<typeof Tedious>()
  const { EventEmitter } = await import("node:events")

  class MockRequest {
    constructor(
      readonly sql: string,
      readonly callback: (cause: unknown, rowCount: number, rows: ReadonlyArray<any>) => void
    ) {}

    addParameter() {}
    addOutputParameter() {}
    on() {}
  }

  class MockConnection extends EventEmitter {
    closed = false

    connect(callback: (cause: unknown) => void) {
      callback(null)
    }

    close() {
      this.closed = true
    }

    cancel() {}

    execSql(request: MockRequest) {
      request.callback(null, 1, [[{ metadata: { colName: "owner" }, value: "mssql" }]])
    }

    beginTransaction(callback: (cause: unknown) => void) {
      callback(null)
    }

    commitTransaction(callback: (cause: unknown) => void) {
      callback(null)
    }

    saveTransaction(callback: (cause: unknown) => void) {
      callback(null)
    }

    rollbackTransaction(callback: (cause: unknown) => void) {
      callback(null)
    }
  }

  return {
    ...original,
    Connection: MockConnection,
    Request: MockRequest
  }
})

describe("MssqlClient transaction isolation", () => {
  it.effect("keeps transactions isolated from other SqlClient instances", () =>
    Effect.gen(function*() {
      const execute = (): Effect.Effect<ReadonlyArray<any>> => Effect.succeed([{ owner: "other" }])
      const otherConnection: SqlConnection.Connection = {
        execute,
        executeRaw: execute,
        executeValues: execute,
        executeUnprepared: execute,
        executeValuesUnprepared: execute,
        executeStream: () => Stream.fromEffect(execute())
      }
      const mssql = yield* MssqlClient.make({ server: "localhost" })
      const other = yield* SqlClient.make({
        driver: "other",
        acquirer: Effect.succeed(otherConnection),
        compiler: MssqlClient.makeCompiler(),
        spanAttributes: []
      })

      assert.deepStrictEqual(
        yield* other.withTransaction(mssql`SELECT owner FROM marker`),
        [{ owner: "mssql" }]
      )
      assert.deepStrictEqual(
        yield* mssql.withTransaction(other`SELECT owner FROM marker`),
        [{ owner: "other" }]
      )
    }).pipe(Effect.provide(Reactivity.layer)))
})
