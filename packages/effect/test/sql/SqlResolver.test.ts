import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, RequestResolver } from "effect"
import * as Schema from "effect/Schema"
import { SqlResolver } from "effect/sql"

describe("SqlResolver", () => {
  describe("grouped", () => {
    it.effect("does not execute a batch when every request fails encoding", () =>
      Effect.gen(function*() {
        let executions = 0
        const resolver = SqlResolver.grouped({
          Request: Schema.Number.check(Schema.isGreaterThan(0)),
          RequestGroupKey: (request) => request,
          Result: Schema.Number,
          ResultGroupKey: (result) => result,
          execute: (inputs) => {
            executions++
            return Effect.succeed(inputs)
          }
        })

        const error = yield* Effect.flip(SqlResolver.request(-1, resolver))

        assert.strictEqual(error._tag, "SchemaError")
        assert.strictEqual(executions, 0)
      }))

    it.effect("completes valid requests when another grouped request fails encoding", () =>
      Effect.gen(function*() {
        const resolver = SqlResolver.grouped({
          Request: Schema.DateFromString,
          RequestGroupKey: (date) => date.toISOString(),
          Result: Schema.String,
          ResultGroupKey: (value) => value,
          execute: Effect.succeed
        })
        const execute = SqlResolver.request(resolver)
        const isoDate = "2026-01-01T00:00:00.000Z"

        const [error, valid] = yield* Effect.all([
          Effect.flip(execute(new Date(NaN))),
          Effect.exit(execute(new Date(isoDate)))
        ], { concurrency: "unbounded" })

        assert.strictEqual(error._tag, "SchemaError")
        assert.deepStrictEqual(valid, Exit.succeed([isoDate]))
      }))
  })

  describe("findById", () => {
    it.effect("does not execute a batch when every request fails encoding", () =>
      Effect.gen(function*() {
        let executions = 0
        const resolver = SqlResolver.findById({
          Id: Schema.Number.check(Schema.isGreaterThan(0)),
          Result: Schema.Struct({ id: Schema.Number }),
          ResultId: (result) => result.id,
          execute: (inputs) => {
            executions++
            return Effect.succeed(inputs.map((id) => ({ id })))
          }
        })

        const error = yield* Effect.flip(SqlResolver.request(-1, resolver))

        assert.strictEqual(error._tag, "SchemaError")
        assert.strictEqual(executions, 0)
      }))

    it.effect("completes duplicate requests when id encoding fails", () =>
      Effect.gen(function*() {
        const resolver = SqlResolver.findById({
          Id: Schema.Number.check(Schema.isGreaterThan(0)),
          Result: Schema.Struct({ id: Schema.Number }),
          ResultId: (result) => result.id,
          execute: (inputs) => Effect.succeed(inputs.map((id) => ({ id })))
        })
        const execute = SqlResolver.request(resolver)

        const errors = yield* Effect.all([
          Effect.flip(execute(-1)),
          Effect.flip(execute(-1))
        ], { concurrency: "unbounded" })

        assert.deepStrictEqual(errors.map((error) => error._tag), ["SchemaError", "SchemaError"])
      }))

    it.effect("caches the schema error of an id that fails encoding in a mixed batch", () =>
      Effect.gen(function*() {
        const resolver = yield* SqlResolver.findById({
          Id: Schema.Number.check(Schema.isGreaterThan(0)),
          Result: Schema.Struct({ id: Schema.Number }),
          ResultId: (result) => result.id,
          execute: (inputs) => Effect.succeed(inputs.map((id) => ({ id })))
        }).pipe(RequestResolver.withCache({ capacity: 10 }))
        const execute = SqlResolver.request(resolver)

        yield* Effect.all([
          Effect.exit(execute(-1)),
          execute(2)
        ], { concurrency: "unbounded" })
        // Let the batch finish completing its remaining entries.
        yield* Effect.yieldNow
        const error = yield* Effect.flip(execute(-1))

        assert.strictEqual(error._tag, "SchemaError")
      }))

    it.effect("encodes the requested id instead of the deduplication key", () =>
      Effect.gen(function*() {
        const batches: Array<Array<string>> = []
        const resolver = SqlResolver.findById({
          Id: Schema.NumberFromString,
          Result: Schema.Struct({ id: Schema.Number }),
          ResultId: (result) => result.id,
          execute: (inputs) => {
            batches.push([...inputs])
            return Effect.succeed(inputs.map((id) => ({ id: Number(id) })))
          }
        })

        yield* SqlResolver.request(-0, resolver)

        assert.deepStrictEqual(batches, [["-0"]])
      }))

    it.effect("deduplicates requests by id", () =>
      Effect.gen(function*() {
        const batches: Array<Array<number>> = []
        const FindById = SqlResolver.findById({
          Id: Schema.Number,
          Result: Schema.Struct({ id: Schema.Number, name: Schema.String }),
          ResultId: (result) => result.id,
          execute: (ids) => {
            batches.push([...ids])
            return Effect.succeed(ids.map((id) => ({ id, name: `name${id}` })))
          }
        })
        const execute = SqlResolver.request(FindById)

        assert.deepStrictEqual(
          yield* Effect.all({
            one: execute(1),
            oneAgain: execute(1),
            two: execute(2)
          }, { concurrency: "unbounded" }),
          {
            one: { id: 1, name: "name1" },
            oneAgain: { id: 1, name: "name1" },
            two: { id: 2, name: "name2" }
          }
        )
        assert.deepStrictEqual(batches, [[1, 2]])
      }))
  })

  describe("ordered", () => {
    it.effect("does not execute a batch when every request fails encoding", () =>
      Effect.gen(function*() {
        let executions = 0
        const resolver = SqlResolver.ordered({
          Request: Schema.Number.check(Schema.isGreaterThan(0)),
          Result: Schema.String,
          execute: (inputs) => {
            executions++
            return Effect.succeed(inputs.map(String))
          }
        })

        const error = yield* Effect.flip(SqlResolver.request(-1, resolver))

        assert.strictEqual(error._tag, "SchemaError")
        assert.strictEqual(executions, 0)
      }))

    it.effect("keeps valid results aligned when another request fails encoding", () =>
      Effect.gen(function*() {
        const resolver = SqlResolver.ordered({
          Request: Schema.Number.check(Schema.isGreaterThan(0)),
          Result: Schema.String,
          execute: (inputs) => Effect.succeed(inputs.map((input) => `value-${input}`))
        })
        const execute = SqlResolver.request(resolver)
        const [invalid, valid] = yield* Effect.all([
          Effect.exit(execute(-1)),
          Effect.exit(execute(2))
        ], { concurrency: "unbounded" })

        assert(Exit.isFailure(invalid))
        assert(Exit.isSuccess(valid))
        assert.strictEqual(valid.value, "value-2")
      }))
  })

  describe("void", () => {
    it.effect("does not execute a batch when every request fails encoding", () =>
      Effect.gen(function*() {
        let executions = 0
        const resolver = SqlResolver.void({
          Request: Schema.Number.check(Schema.isGreaterThan(0)),
          execute: (inputs) => {
            executions++
            return Effect.succeed(inputs)
          }
        })

        const error = yield* Effect.flip(SqlResolver.request(-1, resolver))

        assert.strictEqual(error._tag, "SchemaError")
        assert.strictEqual(executions, 0)
      }))

    it.effect("caches the schema error of a request that fails encoding in a mixed batch", () =>
      Effect.gen(function*() {
        const resolver = yield* SqlResolver.void({
          Request: Schema.Number.check(Schema.isGreaterThan(0)),
          execute: Effect.succeed
        }).pipe(RequestResolver.withCache({ capacity: 10 }))
        const execute = SqlResolver.request(resolver)

        yield* Effect.all([
          Effect.exit(execute(-1)),
          execute(2)
        ], { concurrency: "unbounded" })
        const error = yield* Effect.flip(execute(-1))

        assert.strictEqual(error._tag, "SchemaError")
      }))
  })
})
