import { LibsqlClient } from "@effect/sql-libsql"
import { assert, describe, it } from "@effect/vitest"
import * as Libsql from "@libsql/client"
import { Effect } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"

describe("Client", () => {
  it.effect("classifies SQLite constraint errors from libsql raw codes", () =>
    Effect.gen(function*() {
      const sql = yield* LibsqlClient.make({ url: ":memory:" })
      yield* sql`CREATE TABLE constraints (id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT NOT NULL)`
      yield* sql`INSERT INTO constraints (id, email, name) VALUES (1, ${"first@example.com"}, ${"first"})`

      const unique = yield* Effect.flip(
        sql`INSERT INTO constraints (id, email, name) VALUES (2, ${"first@example.com"}, ${"second"})`
      )
      const primaryKey = yield* Effect.flip(
        sql`INSERT INTO constraints (id, email, name) VALUES (1, ${"other@example.com"}, ${"third"})`
      )
      const notNull = yield* Effect.flip(
        sql`INSERT INTO constraints (id, email, name) VALUES (3, ${"third@example.com"}, ${null})`
      )

      assert.strictEqual(primaryKey.reason._tag, "ConstraintError")
      assert.strictEqual(notNull.reason._tag, "ConstraintError")
      assert.strictEqual(unique.reason._tag, "UniqueViolation")
      if (unique.reason._tag === "UniqueViolation") {
        assert.strictEqual(unique.reason.constraint, "constraints.email")
      }
      assert.strictEqual(unique.reason.operation, "execute")
    }).pipe(
      Effect.scoped,
      Effect.provide(Reactivity.layer)
    ))

  it.effect("classifies frozen SDK rejections without mutating them", () =>
    Effect.gen(function*() {
      const sdk = Libsql.createClient({ url: ":memory:" })
      yield* Effect.addFinalizer(() => Effect.sync(() => sdk.close()))
      const execute = sdk.execute.bind(sdk)
      const rejections: Array<object> = []
      sdk.execute = (async (statement: Libsql.InStatement) => {
        try {
          return await execute(statement)
        } catch (error) {
          const frozen = Object.freeze(error) as object
          rejections.push(frozen)
          throw frozen
        }
      }) as typeof sdk.execute
      const sql = yield* LibsqlClient.make({ liveClient: sdk })
      yield* sql`CREATE TABLE frozen_constraints (id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT NOT NULL)`
      yield* sql`INSERT INTO frozen_constraints (id, email, name) VALUES (1, ${"first@example.com"}, ${"first"})`

      const unique = yield* Effect.flip(
        sql`INSERT INTO frozen_constraints (id, email, name) VALUES (2, ${"first@example.com"}, ${"second"})`
      )
      const notNull = yield* Effect.flip(
        sql`INSERT INTO frozen_constraints (id, email, name) VALUES (3, ${"third@example.com"}, ${null})`
      )

      assert.strictEqual(unique.reason._tag, "UniqueViolation")
      if (unique.reason._tag === "UniqueViolation") {
        assert.strictEqual(unique.reason.constraint, "frozen_constraints.email")
      }
      assert.strictEqual(unique.reason.cause, rejections[0])
      assert.strictEqual(notNull.reason._tag, "ConstraintError")
      assert.strictEqual(notNull.reason.cause, rejections[1])
      assert.strictEqual("errno" in rejections[0], false)
      assert.strictEqual("errno" in rejections[1], false)
    }).pipe(
      Effect.scoped,
      Effect.provide(Reactivity.layer)
    ))
})
