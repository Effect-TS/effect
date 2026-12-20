import { PgliteClient, PgliteMigrator } from "@effect/sql-pglite"
import { assert, describe, layer } from "@effect/vitest"
import { Effect, Layer, Option, Tracer } from "effect"
import * as Migrator from "effect/sql/Migrator"
import { SqlClient } from "effect/sql/SqlClient"
import * as Statement from "effect/sql/Statement"

const ClientLayer = PgliteClient.layer({})

const loader = Effect.succeed([
  [
    1,
    "init",
    Effect.succeed(Effect.gen(function*() {
      const sql = yield* SqlClient
      yield* sql`CREATE TABLE migrator_test (id SERIAL PRIMARY KEY, value TEXT)`
    }))
  ] as const,
  [
    2,
    "insert",
    Effect.succeed(Effect.gen(function*() {
      const sql = yield* SqlClient
      yield* sql`INSERT INTO migrator_test (value) VALUES ('hello')`
    }))
  ] as const
])

const MigratorLayer = PgliteMigrator.layer({ loader }).pipe(Layer.provide(ClientLayer))

describe("PgliteMigrator", () => {
  layer(Layer.merge(ClientLayer, MigratorLayer), { timeout: "30 seconds" })((it) => {
    it.effect("runs migrations and records them", () =>
      Effect.gen(function*() {
        const sql = yield* PgliteClient.PgliteClient
        const rows = yield* sql<{ value: string }>`SELECT value FROM migrator_test`
        assert.deepStrictEqual(rows, [{ value: "hello" }])
        const migrations = yield* sql<
          { migration_id: number; name: string }
        >`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`
        assert.deepStrictEqual(
          migrations.map((m) => [m.migration_id, m.name]),
          [[1, "init"], [2, "insert"]]
        )
      }))
  })
})

describe("Migrator.make", () => {
  layer(ClientLayer, { timeout: "30 seconds" })((it) => {
    it.effect("wraps a run with no pending migrations in a span", () =>
      Effect.gen(function*() {
        const table = "traced_make_migrations"
        const spans: Array<Tracer.NativeSpan> = []
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options)
            spans.push(span)
            return span
          }
        })
        yield* PgliteMigrator.run({ loader: Migrator.fromRecord({}), table }).pipe(Effect.withTracer(tracer))

        const run = spans.find((span) => span.name === "Migrator.run")
        assert.strictEqual(run?.attributes.get("effect.sql.migrator.table"), table)
        assert.strictEqual(run?.status._tag, "Ended")
        assert.deepStrictEqual(
          spans.filter((span) => Option.isNone(span.parent)).map((span) => span.name),
          ["Migrator.run"]
        )
      }))

    it.effect("reuses a migrations table whose name needs quoting", () =>
      Effect.gen(function*() {
        const table = "MixedCase_make_migrations"
        const loader = Migrator.fromRecord({ "1_first": Effect.void })
        yield* PgliteMigrator.run({ loader, table })

        const completed = yield* PgliteMigrator.run({ loader, table })

        assert.deepStrictEqual(completed, [])
      }))

    it.effect("rejects an out-of-order migration before running pending migrations", () =>
      Effect.gen(function*() {
        const table = "out_of_order_migrations"
        const applied = { "1_init": Effect.void, "3_add_preferences": Effect.void }
        yield* PgliteMigrator.run({ loader: Migrator.fromRecord(applied), table })

        let executed = false
        const migration = Effect.sync(() => {
          executed = true
        })
        const loader = Migrator.fromRecord({
          ...applied,
          "2_add_email": migration,
          "4_add_phone": migration
        })
        const result = yield* Effect.result(PgliteMigrator.run({ loader, table }))

        assert.isFalse(executed)
        assert(result._tag === "Failure")
        assert(result.failure._tag === "MigrationError")
        assert.strictEqual(result.failure.kind, "BadState")
        assert.include(
          result.failure.message,
          `"2_add_email" has not been applied, but its id is lower than the latest applied migration "3_add_preferences"`
        )
      }))

    it.effect("reports both names when an applied migration ID is reused", () =>
      Effect.gen(function*() {
        const table = "renamed_migrations"
        yield* PgliteMigrator.run({ loader: Migrator.fromRecord({ "2_add_email": Effect.void }), table })

        const loader = Migrator.fromRecord({ "2_add_preferences": Effect.void })
        const error = yield* Effect.flip(PgliteMigrator.run({ loader, table }))

        assert(error._tag === "MigrationError")
        assert.strictEqual(error.kind, "BadState")
        assert.include(error.message, `"2_add_email" was applied, but id 2 is now loaded as "2_add_preferences"`)
      }))

    it.effect("allows numbering gaps and applied migrations missing from the loader", () =>
      Effect.gen(function*() {
        const table = "rolling_deploy_migrations"
        yield* PgliteMigrator.run({
          loader: Migrator.fromRecord({
            "1_init": Effect.void,
            "3_add_email": Effect.void,
            "4_add_phone": Effect.void
          }),
          table
        })

        const older = yield* PgliteMigrator.run({
          loader: Migrator.fromRecord({ "1_init": Effect.void, "3_add_email": Effect.void }),
          table
        })
        const newer = yield* PgliteMigrator.run({
          loader: Migrator.fromRecord({ "1_init": Effect.void, "7_add_preferences": Effect.void }),
          table
        })

        assert.deepStrictEqual(older, [])
        assert.deepStrictEqual(newer, [[7, "add_preferences"]])
      }))

    it.effect("transforms only the migrations table writes", () =>
      Effect.gen(function*() {
        const transformed: Array<string> = []
        const run = Migrator.make({
          transformWrites: (effect) =>
            Effect.provideService(effect, Statement.CurrentTransformer, (statement) =>
              Effect.sync(() => {
                transformed.push(statement.compile()[0])
                return statement
              }))
        })

        yield* run({ loader: Migrator.fromRecord({ "1_first": Effect.void }), table: "transformed_make_migrations" })

        assert.deepStrictEqual(transformed.map((sql) => sql.split(" ")[0]), ["CREATE", "INSERT"])
      }))
  })
})
