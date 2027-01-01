import { MssqlClient } from "@effect/sql-mssql"
import { assert, it } from "@effect/vitest"
import { Effect, Fiber } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { MssqlDatabase } from "./utils.ts"

it.layer(MssqlDatabase.layer, { timeout: "90 seconds" })((it) => {
  it.effect("can query after interrupting a request in a single-connection pool", () =>
    Effect.gen(function*() {
      const database = yield* MssqlDatabase
      const client = yield* MssqlClient.make({
        ...database,
        minConnections: 1,
        maxConnections: 1
      })
      // Start the request before interrupting it; do not wait for the server
      // delay or give the cancellation acknowledgement time to arrive.
      const pending = yield* client`WAITFOR DELAY '00:00:10'`.pipe(Effect.forkScoped({ startImmediately: true }))
      yield* Fiber.interrupt(pending)
      const rows = yield* client<{ value: number }>`SELECT 42 AS value`
      assert.deepStrictEqual(rows, [{ value: 42 }])
    }).pipe(Effect.provide(Reactivity.layer)))
})
