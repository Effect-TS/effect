import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Fiber } from "effect"
import { Reactivity } from "effect/reactivity"
import { createRequire } from "node:module"
import * as Semver from "semver"
import { vi } from "vitest"

const state = vi.hoisted(() => ({
  database: {
    close() {},
    execute: async (_sql?: string): Promise<{ rowsAffected: number; rows: Array<Record<string, unknown>> }> => ({
      rowsAffected: 0,
      rows: [{ value: 1 }]
    }),
    executeRaw: async () => ({ rowsAffected: 0, rawRows: [[1]], columnNames: ["value"] }),
    executeRawSync: () => ({ rowsAffected: 0, rawRows: [[1]], columnNames: ["value"] }),
    executeSync: () => ({ rowsAffected: 0, rows: [{ value: 1 }] })
  }
}))

vi.mock("@op-engineering/op-sqlite", () => ({
  open: () => state.database
}))

import { SqliteClient } from "@effect/sql-sqlite-react-native"

const require = createRequire(import.meta.url)

describe("Client", () => {
  it.effect("should work", () => Effect.void)

  it.effect("returns array rows from synchronous values queries", () =>
    Effect.gen(function*() {
      const sql = yield* SqliteClient.make({ filename: "test.db" })
      const rows = yield* sql`SELECT 1 AS value`.values
      const unpreparedRows = yield* sql`SELECT 1 AS value`.valuesUnprepared
      assert.deepStrictEqual(rows, [[1]])
      assert.deepStrictEqual(unpreparedRows, [[1]])
    }).pipe(Effect.provide(Reactivity.layer)))

  it.effect("returns array rows from asynchronous values queries", () =>
    Effect.gen(function*() {
      const sql = yield* SqliteClient.make({ filename: "test.db" })
      const rows = yield* SqliteClient.withAsyncQuery(sql`SELECT 1 AS value`.values)
      const unpreparedRows = yield* SqliteClient.withAsyncQuery(sql`SELECT 1 AS value`.valuesUnprepared)
      assert.deepStrictEqual(rows, [[1]])
      assert.deepStrictEqual(unpreparedRows, [[1]])
    }).pipe(Effect.provide(Reactivity.layer)))

  it("peer range accepts op-sqlite 17 and the tested op-sqlite version", () => {
    const peerRange = require("../package.json").peerDependencies["@op-engineering/op-sqlite"]
    const testedVersion = require("@op-engineering/op-sqlite/package.json").version
    assert.isTrue(Semver.satisfies("17.1.2", peerRange))
    assert.isTrue(Semver.satisfies(testedVersion, peerRange), `${testedVersion} is outside ${peerRange}`)
  })

  it.effect("keeps AsyncQuery BEGIN uninterruptible so the shared connection is not leaked", () =>
    Effect.gen(function*() {
      const originalExecute = state.database.execute
      const beginStarted = yield* Deferred.make<void>()
      let finishBegin!: () => void
      const queries: Array<string> = []
      state.database.execute = (sql?: string) => {
        queries.push(sql ?? "")
        if (sql === "BEGIN") {
          return new Promise<{ rowsAffected: number; rows: Array<Record<string, unknown>> }>((resolve) => {
            finishBegin = () => resolve({ rowsAffected: 0, rows: [] })
            Effect.runSync(Deferred.succeed(beginStarted, undefined))
          })
        }
        return Promise.resolve({ rowsAffected: 0, rows: [] })
      }
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          state.database.execute = originalExecute
        })
      )

      const sql = yield* SqliteClient.make({ filename: "test.db" })
      const tx = yield* Effect.forkChild(SqliteClient.withAsyncQuery(sql.withTransaction(Effect.void)))
      yield* Deferred.await(beginStarted)
      const interrupting = yield* Effect.forkChild(Fiber.interrupt(tx))
      yield* Effect.yieldNow
      assert.isUndefined(interrupting.pollUnsafe())

      finishBegin()
      yield* Fiber.join(interrupting)
      assert.deepStrictEqual(queries, ["BEGIN", "ROLLBACK"])
    }).pipe(Effect.provide(Reactivity.layer)))
})
