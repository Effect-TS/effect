import { LibsqlClient } from "@effect/sql-libsql"
import { assert, describe, it } from "@effect/vitest"
import * as Libsql from "@libsql/client"
import { Effect } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"

class WrappedDriverError extends Error {
  readonly #inner: Libsql.LibsqlError
  constructor(inner: Libsql.LibsqlError) {
    super(inner.message)
    this.#inner = inner
  }
  get code() {
    return this.#inner.code
  }
  get rawCode() {
    return this.#inner.rawCode
  }
}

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

  it.effect("classifies frozen SDK rejections that carry a nonnumeric errno", () =>
    Effect.gen(function*() {
      const sdk = Libsql.createClient({ url: ":memory:" })
      yield* Effect.addFinalizer(() => Effect.sync(() => sdk.close()))
      const execute = sdk.execute.bind(sdk)
      const rejections: Array<Libsql.LibsqlError & { readonly errno: null }> = []
      sdk.execute = (async (statement: Libsql.InStatement) => {
        try {
          return await execute(statement)
        } catch (error) {
          const decorated = Object.freeze(Object.assign(error as Libsql.LibsqlError, { errno: null }))
          rejections.push(decorated)
          throw decorated
        }
      }) as typeof sdk.execute
      const sql = yield* LibsqlClient.make({ liveClient: sdk })
      yield* sql`CREATE TABLE decorated_constraints (id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT NOT NULL)`
      yield* sql`INSERT INTO decorated_constraints (id, email, name) VALUES (1, ${"first@example.com"}, ${"first"})`

      const unique = yield* Effect.flip(
        sql`INSERT INTO decorated_constraints (id, email, name) VALUES (2, ${"first@example.com"}, ${"second"})`
      )
      const notNull = yield* Effect.flip(
        sql`INSERT INTO decorated_constraints (id, email, name) VALUES (3, ${"third@example.com"}, ${null})`
      )

      assert.strictEqual(unique.reason._tag, "UniqueViolation")
      if (unique.reason._tag === "UniqueViolation") {
        assert.strictEqual(unique.reason.constraint, "decorated_constraints.email")
      }
      assert.strictEqual(unique.reason.cause, rejections[0])
      assert.strictEqual(notNull.reason._tag, "ConstraintError")
      assert.strictEqual(notNull.reason.cause, rejections[1])
      assert.strictEqual(rejections[0].errno, null)
      assert.strictEqual(rejections[1].errno, null)
      assert.strictEqual(rejections[1].rawCode, 1299)
    }).pipe(
      Effect.scoped,
      Effect.provide(Reactivity.layer)
    ))

  it.effect("classifies getter-backed SDK rejections without retaining the wrapper", () =>
    Effect.gen(function*() {
      const sdk = Libsql.createClient({ url: ":memory:" })
      yield* Effect.addFinalizer(() => Effect.sync(() => sdk.close()))
      const execute = sdk.execute.bind(sdk)
      const rejections: Array<WrappedDriverError> = []
      sdk.execute = (async (statement: Libsql.InStatement) => {
        try {
          return await execute(statement)
        } catch (error) {
          const wrapped = new WrappedDriverError(error as Libsql.LibsqlError)
          rejections.push(wrapped)
          throw wrapped
        }
      }) as typeof sdk.execute
      const sql = yield* LibsqlClient.make({ liveClient: sdk })
      yield* sql`CREATE TABLE wrapped_constraints (id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT NOT NULL)`
      yield* sql`INSERT INTO wrapped_constraints (id, email, name) VALUES (1, ${"first@example.com"}, ${"first"})`

      const unique = yield* Effect.flip(
        sql`INSERT INTO wrapped_constraints (id, email, name) VALUES (2, ${"first@example.com"}, ${"second"})`
      )
      const notNull = yield* Effect.flip(
        sql`INSERT INTO wrapped_constraints (id, email, name) VALUES (3, ${"third@example.com"}, ${null})`
      )

      assert.strictEqual(unique.reason._tag, "UniqueViolation")
      if (unique.reason._tag === "UniqueViolation") {
        assert.strictEqual(unique.reason.constraint, "wrapped_constraints.email")
      }
      assert.strictEqual(unique.reason.cause, rejections[0])
      assert.strictEqual(notNull.reason._tag, "ConstraintError")
      assert.strictEqual(notNull.reason.cause, rejections[1])
      assert.strictEqual(rejections[0].code, "SQLITE_CONSTRAINT")
      assert.strictEqual(rejections[1].rawCode, 1299)
      assert.strictEqual("errno" in rejections[0], false)
      assert.strictEqual("errno" in rejections[1], false)
    }).pipe(
      Effect.scoped,
      Effect.provide(Reactivity.layer)
    ))
})
