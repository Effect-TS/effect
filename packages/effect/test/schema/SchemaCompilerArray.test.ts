import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema, SchemaGetter, SchemaParser } from "effect"
import { SchemaCompiler, SchemaJITCompiler } from "effect/schema"

describe("compiled homogeneous Array traversal", () => {
  it.effect("keeps detailed errors and sparse input behavior", () =>
    Effect.gen(function*() {
      const schema = Schema.Array(Schema.NumberFromString)
      const inputs = [["1", "2"], ["bad", "2"], ["1", "bad", "bad"], new Array(2)]
      const snapshot = Effect.fnUntraced(function*() {
        const parse = SchemaParser.decodeUnknownEffect(schema)
        const results = []
        for (const errors of ["first", "all"] as const) {
          for (const input of inputs) {
            results.push(yield* Effect.result(parse(input, { errors })))
          }
        }
        return results
      })
      const interpreted = yield* snapshot()
      SchemaJITCompiler.enable(schema.ast)
      assert.deepStrictEqual(yield* snapshot(), interpreted)
    }))

  it.effect("reads each element once per execution across multiple suspensions", () =>
    Effect.gen(function*() {
      const events: Array<string> = []
      const element = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformEffect((value) =>
          Effect.gen(function*() {
            events.push(value)
            yield* Effect.yieldNow
            return value.toUpperCase()
          })
        ),
        encode: SchemaGetter.passthrough()
      }))
      const schema = Schema.Array(element)
      const reads: Array<number> = []
      const input = ["a", "b"]
      input.forEach((value, index) => {
        Object.defineProperty(input, index, {
          get() {
            reads.push(index)
            return value
          }
        })
      })
      SchemaJITCompiler.enable(schema.ast)
      const program = SchemaParser.decodeUnknownEffect(schema)(input)
      const first = yield* program
      assert.deepStrictEqual(first, ["A", "B"])
      assert.deepStrictEqual(events, ["a", "b"])
      assert.deepStrictEqual(reads, [0, 1])
      const second = yield* program
      assert.notStrictEqual(first, second)
      assert.deepStrictEqual(second, ["A", "B"])
      assert.deepStrictEqual(events, ["a", "b", "a", "b"])
      assert.deepStrictEqual(reads, [0, 1, 0, 1])
    }))

  it("passes missing constructor results to the shared element step", () => {
    for (const optional of [false, true]) {
      const required = Schema.String.annotate({ title: "Array constructor element" })
      const element = optional ? Schema.optionalKey(required) : required
      SchemaCompiler.set(element.ast, {
        decodeEffect: Effect.succeed,
        makeEffect: () => Effect.succeed(SchemaCompiler.missing)
      })
      const schema = Schema.Array(element)
      SchemaJITCompiler.enable(schema.ast)
      const make = SchemaParser.make(schema)
      if (optional) {
        const output = make(["a"])
        assert.strictEqual(output.length, 1)
        assert.strictEqual(0 in output, false)
      } else {
        assert.throws(() => make(["a"]), /Schema validation failed/)
      }
    }
  })

  it.effect("keeps immediate object results on both sides of a suspended element", () =>
    Effect.gen(function*() {
      const field = Schema.String.pipe(Schema.decode({
        decode: SchemaGetter.transformEffect((s) => s === "pause" ? Effect.as(Effect.yieldNow, s) : Effect.succeed(s)),
        encode: SchemaGetter.passthrough()
      }))
      const row = Schema.Struct({ id: Schema.NumberFromString, name: field })
      const schema = Schema.Array(Schema.Array(row))
      SchemaJITCompiler.enable(schema.ast)
      const program = SchemaParser.decodeUnknownEffect(schema)([[
        { id: "1", name: "before" },
        { id: "2", name: "pause" },
        { id: "3", name: "after" }
      ]])
      const first = yield* program
      const second = yield* program
      assert.deepStrictEqual(first, [[
        { id: 1, name: "before" },
        { id: 2, name: "pause" },
        { id: 3, name: "after" }
      ]])
      assert.deepStrictEqual(second, first)
      assert.notStrictEqual(second[0], first[0])
    }))

  it("passes converted rows to their checks before storing them", () => {
    const seen: Array<number> = []
    const row = Schema.Struct({ id: Schema.FiniteFromString }).check(Schema.makeFilter(({ id }) => {
      seen.push(id)
      return id > 0
    }))
    const schema = Schema.Array(row)
    SchemaJITCompiler.enable(schema.ast)
    const decode = SchemaParser.decodeUnknownExit(schema)
    assert.strictEqual(decode([{ id: "1" }, { id: "-2" }, { id: "3" }])._tag, "Failure")
    assert.deepStrictEqual(seen, [1, -2])
    assert.deepStrictEqual(SchemaParser.decodeUnknownSync(schema)([{ id: "4" }]), [{ id: 4 }])
    assert.deepStrictEqual(seen, [1, -2, 4])
  })

  it("keeps the array destination private and accepts an ordinary void success", () => {
    const element = Schema.Void.pipe(Schema.decode({
      decode: SchemaGetter.transform(() => undefined),
      encode: SchemaGetter.passthrough()
    }))
    const arities: Array<number> = []
    SchemaCompiler.set(element.ast, {
      decodeEffect(...args) {
        arities.push(args.length)
        return Effect.void
      }
    })
    const schema = Schema.Array(element)
    SchemaJITCompiler.enable(schema.ast)
    assert.deepStrictEqual(SchemaParser.decodeUnknownSync(schema)([1, 2]), [undefined, undefined])
    assert.deepStrictEqual(arities, [2, 2])
  })
})
