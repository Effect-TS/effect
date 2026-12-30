import { LibsqlClient } from "@effect/sql-libsql"
import { assert, describe, it } from "@effect/vitest"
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
})
