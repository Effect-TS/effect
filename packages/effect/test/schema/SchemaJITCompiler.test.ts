import { assert, describe, it } from "@effect/vitest"
import {
  Cause,
  Effect,
  Exit,
  Result,
  Schema,
  SchemaGetter,
  SchemaIssue,
  SchemaParser,
  SchemaTransformation
} from "effect"
import { SchemaCompiler } from "effect/schema"
// oxlint-disable-next-line no-unassigned-import
import "effect/schema/SchemaJITCompiler/enable"
import { Assert } from "effect/testing"
import { assertSchemaIssueError } from "./assertSchemaIssueError.ts"

const schema = Schema.Struct({
  name: Schema.String,
  count: Schema.Number,
  active: Schema.Boolean,
  nested: Schema.Struct({ value: Schema.String })
})

const decode = SchemaParser.decodeUnknownSync(schema)
const is = SchemaParser.is(schema)

describe("SchemaJITCompiler", () => {
  it("compiles a decoder lazily after import", () => {
    const input = {
      name: "a",
      count: 1,
      active: true,
      nested: { value: "b", extra: true },
      extra: true
    }
    const output = decode(input)

    Assert.equals(output, {
      name: "a",
      count: 1,
      active: true,
      nested: { value: "b" }
    })
    Assert.notStrictEquals(output, input)
    Assert.notStrictEquals(output.nested, input.nested)
  })

  it("compiles type guards", () => {
    Assert.isTrue(is({
      name: "a",
      count: 1,
      active: true,
      nested: { value: "b" }
    }))
    Assert.isFalse(is({
      name: 1,
      count: 1,
      active: true,
      nested: { value: "b" }
    }))

    const defect = new Error("boom")
    let reads = 0
    const error = Assert.throws(() =>
      is({
        get name(): string {
          reads++
          throw defect
        },
        count: 1,
        active: true,
        nested: { value: "b" }
      })
    )
    assert(error instanceof Error)
    Assert.strictEquals(error.message, "Type guard adapter can only return false for schema issues")
    assert(Cause.hasDies(error.cause as Cause.Cause<never>))
    Assert.strictEquals(reads, 1)
  })

  it("treats declared fields named after Object.prototype members as absent from a plain object", () => {
    const schema = Schema.Struct({
      constructor: Schema.optionalKey(Schema.String),
      toString: Schema.optional(Schema.String),
      valueOf: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("default")))
    })

    Assert.equals<unknown>(SchemaParser.decodeUnknownSync(schema)({}), { valueOf: "default" })
    Assert.isTrue(SchemaParser.is(Schema.Struct({ constructor: Schema.optionalKey(Schema.String) }))({}))
  })

  it("reports an inherited required Object.prototype field as missing", () => {
    const input = Object.create({ toString: "inherited" })
    const error = Assert.throws(() => SchemaParser.decodeUnknownSync(Schema.Struct({ toString: Schema.String }))(input))
    assertSchemaIssueError(error, `Missing key\n  at ["toString"]`)
  })

  it("does not confuse a valid value with the invalid sentinel", () => {
    const schemas = [
      Schema.Union([Schema.Symbol, Schema.String]),
      Schema.Union([Schema.UniqueSymbol(SchemaCompiler.invalid), Schema.Literal("valid")])
    ]
    for (const schema of schemas) {
      Assert.isTrue(SchemaParser.is(schema)(SchemaCompiler.invalid))
      Assert.strictEquals(SchemaParser.decodeUnknownSync(schema)(SchemaCompiler.invalid), SchemaCompiler.invalid)
    }
  })

  it("uses default options in compiled type guards", () => {
    const structural = Schema.Struct({ value: Schema.String })
    const is = SchemaParser.is(structural)
    Assert.isTrue(is({ value: "a" }))
    Assert.isTrue(is({ value: "a", extra: true }))
    Assert.isFalse(is({ value: 1 }))

    const checked = Schema.Struct({ a: Schema.String, b: Schema.String }).check(
      Schema.makeFilter((value, _ast, options) => options.reportInput === true && !Object.hasOwn(value, "extra"))
    )
    const input = { b: "b", a: "a", extra: true }
    Assert.isFalse(SchemaParser.is(checked)(input))
    Assert.equals(SchemaParser.decodeUnknownSync(checked)(input, { reportInput: true }), { a: "a", b: "b" })
    Assert.equals(SchemaParser.decodeUnknownSync(checked)(input, { disableChecks: true }), { a: "a", b: "b" })
    Assert.isFalse(SchemaParser.is(checked)(input))
  })

  it("accepts the invalid sentinel inside a checked composite", () => {
    const schema = Schema.Struct({ value: Schema.Union([Schema.Symbol, Schema.String]) }).check(
      Schema.makeFilter(() => true)
    )
    const input = { value: SchemaCompiler.invalid }
    Assert.isTrue(SchemaParser.is(schema)(input))
    Assert.equals(SchemaParser.decodeUnknownSync(schema)(input), input)
  })

  it("keeps runtime options for nested checks, template parts and record keys", () => {
    const checked = Schema.Struct({
      nested: Schema.Struct({ value: Schema.String }).check(
        Schema.makeFilter((_value, _ast, options) => options.reportInput === true)
      )
    })
    const value = { nested: { value: "valid" } }
    Assert.isFalse(SchemaParser.is(checked)(value))
    Assert.equals(SchemaParser.decodeUnknownSync(checked)(value, { reportInput: true }), value)

    const template = Schema.Struct({
      value: Schema.TemplateLiteral(["prefix-", Schema.String.check(Schema.isMinLength(2))])
    })
    Assert.isFalse(SchemaParser.is(template)({ value: "prefix-a" }))
    Assert.equals(SchemaParser.decodeUnknownSync(template)({ value: "prefix-a" }, { disableChecks: true }), {
      value: "prefix-a"
    })
    Assert.isFalse(SchemaParser.is(template)({ value: "prefix-a" }))

    const record = Schema.Record(Schema.String.check(Schema.isStartingWith("x")), Schema.Number)
    const decode = SchemaParser.decodeUnknownSync(record)
    Assert.equals(decode({ x: 1, y: 2 }), { x: 1 })
    Assert.equals(decode({ x: 1, y: 2 }, { disableChecks: true }), { x: 1, y: 2 })
  })

  it("runs the diagnostic phase after fast validation fails", () => {
    let reads = 0
    const input = {
      get name() {
        reads++
        return 1
      },
      count: 1,
      active: true,
      nested: { value: "b" }
    }

    const error = Assert.throws(() => decode(input))
    assertSchemaIssueError(error, `Expected string\n  at ["name"]`)
    Assert.strictEquals(reads, 2)
  })

  it("runs one diagnostic pass for a nested failure", () => {
    let checks = 0
    const decode = SchemaParser.decodeUnknownSync(Schema.Struct({
      nested: Schema.Struct({
        value: Schema.String.check(Schema.makeFilter(() => {
          checks++
          return false
        }))
      })
    }))

    const error = Assert.throws(() => decode({ nested: { value: "invalid" } }))
    assertSchemaIssueError(
      error,
      `Expected <filter>
  at ["nested"]["value"]`
    )
    Assert.strictEquals(checks, 2)
  })

  it("preserves diagnostics with shared parser helpers", () => {
    const schema = Schema.Struct({ value: Schema.String })
    const decode = SchemaParser.decodeUnknownSync(schema)

    Assert.equals(decode({ value: "a", extra: true }), { value: "a" })
    {
      const error = Assert.throws(() => decode({ value: 1 }))
      assertSchemaIssueError(
        error,
        `Expected string
  at ["value"]`
      )
    }
    {
      const error = Assert.throws(() => decode({ value: "a", extra: true }, { onExcessProperty: "error" }))
      assertSchemaIssueError(
        error,
        `Expected no excess property
  at ["extra"]`
      )
    }
  })

  it("executes transformations and middleware once", () => {
    let transformations = 0
    const transformed = Schema.String.pipe(
      Schema.decodeTo(
        Schema.String.check(Schema.isMinLength(2)),
        SchemaTransformation.transform({
          decode: (value) => {
            transformations++
            return value.trim()
          },
          encode: (value) => value
        })
      )
    )
    const decodeTransformed = SchemaParser.decodeUnknownSync(transformed)

    Assert.strictEquals(decodeTransformed("  valid  "), "valid")
    Assert.strictEquals(transformations, 1)
    Assert.throws(() => decodeTransformed(" x "))
    Assert.strictEquals(transformations, 2)

    let middlewareRuns = 0
    const middleware = Schema.Struct({ value: Schema.String }).pipe(
      Schema.middlewareDecoding((effect) => {
        middlewareRuns++
        return effect
      })
    )

    Assert.equals(SchemaParser.decodeUnknownSync(middleware)({ value: "valid" }), { value: "valid" })
    Assert.strictEquals(middlewareRuns, 1)
  })

  it("decodes transformed Struct properties with runtime options", () => {
    const schema = Schema.Struct({
      first: Schema.FiniteFromString,
      second: Schema.FiniteFromString
    })

    const decode = SchemaParser.decodeUnknownSync(schema)
    for (
      const options of [
        undefined,
        {},
        { errors: "first" },
        { onExcessProperty: "ignore" },
        { reportInput: true },
        { disableChecks: true }
      ] as const
    ) {
      Assert.equals(decode({ first: "1", second: "2" }, options), { first: 1, second: 2 })
    }
  })

  it("does not replay inlined Struct transformations", () => {
    let transformations = 0
    const transformed = Schema.String.pipe(
      Schema.decodeTo(
        Schema.Number,
        SchemaTransformation.transform({
          decode: (value) => {
            transformations++
            return value === "invalid" ? "invalid" as any : Number(value)
          },
          encode: String
        })
      )
    )
    const decode = SchemaParser.decodeUnknownSync(Schema.Struct({ value: transformed }))

    Assert.equals(decode({ value: "1" }), { value: 1 })
    Assert.strictEquals(transformations, 1)
    Assert.throws(() => decode({ value: false }))
    Assert.strictEquals(transformations, 1)
    Assert.throws(() => decode({ value: "invalid" }))
    Assert.strictEquals(transformations, 2)
  })

  it("applies Struct output and encoding checks after compiled fields without replay", () => {
    let transformations = 0
    let checks = 0
    const schema = Schema.Struct({
      value: Schema.String.pipe(Schema.decodeTo(
        Schema.Number,
        SchemaTransformation.transform({
          decode: (value) => {
            transformations++
            return Number(value)
          },
          encode: String
        })
      ))
    }).check(Schema.makeFilter((output) => {
      checks++
      Assert.equals(Object.keys(output), ["value"])
      return output.value > 0
    })).pipe(
      Schema.flip,
      Schema.check(Schema.makeFilter((input) => input.value !== "01")),
      Schema.flip
    )
    const decode = SchemaParser.decodeUnknownSync(schema)
    Assert.equals(decode({ value: "1", extra: true }), { value: 1 })
    Assert.throws(() => decode({ value: "-1", extra: true }))
    Assert.strictEquals(transformations, 2)
    Assert.strictEquals(checks, 2)

    Assert.equals(decode({ value: "-1" }, { disableChecks: true }), { value: -1 })
    Assert.strictEquals(checks, 2)
    Assert.throws(() => decode({ value: "-1" }, { errors: "all" }))
    Assert.strictEquals(transformations, 4)
    Assert.strictEquals(checks, 3)
    Assert.throws(() => decode({ value: "01" }))
    Assert.strictEquals(transformations, 5)
    Assert.strictEquals(checks, 3)
  })

  it("replaces the parser used by the other decoding adapters", () => {
    let checks = 0
    const schema = Schema.String.check(Schema.makeFilter(() => {
      checks++
      return false
    }))

    Assert.ok(Result.isFailure(SchemaParser.decodeUnknownResult(schema)("value")))
    Assert.strictEquals(checks, 2)
  })

  it("replaces the parser used by encoding adapters", () => {
    let checks = 0
    const schema = Schema.String.check(Schema.makeFilter(() => {
      checks++
      return false
    }))

    Assert.ok(Result.isFailure(SchemaParser.encodeUnknownResult(schema)("value")))
    Assert.strictEquals(checks, 2)
  })

  it("does not replay defects", () => {
    const defect = new Error("boom")
    let reads = 0
    const input = {
      get name(): string {
        reads++
        throw defect
      },
      count: 1,
      active: true,
      nested: { value: "b" }
    }

    const error = Assert.throws(() => decode(input))
    assert(error instanceof Error)
    Assert.strictEquals(error.message, "Sync adapter can only throw schema issues")
    assert(Cause.hasDies(error.cause as Cause.Cause<never>))
    Assert.strictEquals(reads, 1)
  })

  it("honors explicit ParseOptions in the compiled diagnostic phase", () => {
    const error = Assert.throws(() =>
      decode({
        name: "a",
        count: 1,
        active: true,
        nested: { value: "b", nestedExtra: true },
        extra: true
      }, { onExcessProperty: "error", errors: "all" })
    )
    assertSchemaIssueError(
      error,
      `Expected no excess property
  at ["extra"]
Expected no excess property
  at ["nested"]["nestedExtra"]`
    )
  })

  it("compiles symbol-keyed Struct properties", () => {
    const key = Symbol("key")
    const decode = SchemaParser.decodeUnknownSync(Schema.Struct({
      text: Schema.String,
      [key]: Schema.Number
    }))
    const output = decode({ text: "value", [key]: 1, extra: true })

    Assert.strictEquals(output.text, "value")
    Assert.strictEquals(output[key], 1)
    Assert.equals(Reflect.ownKeys(output), ["text", key])
  })

  it("uses the interpreter for unsupported schemas", () => {
    const date = new Date(0)
    const decode = SchemaParser.decodeUnknownSync(Schema.instanceOf(Date))
    Assert.strictEquals(decode(date), date)
  })

  it("uses the interpreter when dynamic function generation is unavailable", () => {
    const Function = globalThis.Function
    try {
      globalThis.Function = (() => {
        throw new Error("dynamic function generation unavailable")
      }) as any
      const schema = Schema.Struct({ value: Schema.String })
      const getParser = schema.ast.getParser.bind(schema.ast)
      let interpreterConstructions = 0
      Object.defineProperty(schema.ast, "getParser", {
        configurable: true,
        value(...args: Parameters<typeof getParser>) {
          interpreterConstructions++
          return getParser(...args)
        }
      })
      const decode = SchemaParser.decodeUnknownSync(schema)

      Assert.equals(decode({ value: "a" }), { value: "a" })
      Assert.strictEquals(interpreterConstructions, 1)
      const error = Assert.throws(() => decode({ value: 1 }))
      assertSchemaIssueError(
        error,
        `Expected string
  at ["value"]`
      )
    } finally {
      globalThis.Function = Function
    }
  })

  it("compiles primitive leaves without confusing undefined with a missing key", () => {
    const decode = SchemaParser.decodeUnknownSync(Schema.Struct({
      undefined: Schema.Undefined,
      unknown: Schema.Unknown,
      bigint: Schema.BigInt,
      symbol: Schema.Symbol,
      literal: Schema.Literal("a")
    }))
    const symbol = globalThis.Symbol("a")

    Assert.equals(
      decode({ undefined, unknown: undefined, bigint: 1n, symbol, literal: "a", extra: true }),
      { undefined, unknown: undefined, bigint: 1n, symbol, literal: "a" }
    )
    const error = Assert.throws(() => decode({ unknown: undefined, bigint: 1n, symbol, literal: "a" }))
    assertSchemaIssueError(error, `Missing key\n  at ["undefined"]`)
  })

  it("compiles arrays and tuples with rest and tail elements", () => {
    const decodeArray = SchemaParser.decodeUnknownSync(Schema.Array(Schema.String))
    Assert.equals(decodeArray(["a", "b"]), ["a", "b"])

    const decodeTuple = SchemaParser.decodeUnknownSync(
      Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Number, Schema.Boolean])
    )
    Assert.equals(decodeTuple(["a", 1, 2, true]), ["a", 1, 2, true])
    const error = Assert.throws(() => decodeTuple(["a", 1, 2]))
    assertSchemaIssueError(error, `Expected boolean\n  at [2]`)
  })

  it("compiles optional tuple elements", () => {
    const schema = Schema.Tuple([Schema.optionalKey(Schema.String)])
    const decode = SchemaParser.decodeUnknownSync(schema)
    const is = SchemaParser.is(schema)

    Assert.equals(decode([]), [])
    Assert.equals(decode(["a"]), ["a"])
    Assert.isTrue(is([]))
    Assert.isTrue(is(["a"]))
    Assert.isFalse(is([1]))
  })

  it("compiles primitive anyOf and oneOf unions", () => {
    const decodeAnyOf = SchemaParser.decodeUnknownSync(
      Schema.Union([Schema.Literal("a"), Schema.Literal("b"), Schema.Number])
    )
    Assert.strictEquals(decodeAnyOf("b"), "b")
    Assert.strictEquals(decodeAnyOf(1), 1)
    {
      const error = Assert.throws(() => decodeAnyOf(true))
      assertSchemaIssueError(error, "Expected \"a\" | \"b\" | number")
    }

    const decodeOneOf = SchemaParser.decodeUnknownSync(
      Schema.Union([Schema.String, Schema.Literal("a")], { mode: "oneOf" })
    )
    Assert.strictEquals(decodeOneOf("b"), "b")
    {
      const error = Assert.throws(() => decodeOneOf("a"))
      assertSchemaIssueError(error, "Expected exactly one member to match")
    }
  })

  it("compiles structural unions through canonical candidate selection", () => {
    const decodeTagged = SchemaParser.decodeUnknownSync(Schema.Union([
      Schema.Struct({ kind: Schema.Literal("a"), value: Schema.String }),
      Schema.Struct({ kind: Schema.Literal("b"), value: Schema.Number })
    ]))
    Assert.equals(
      decodeTagged({ kind: "b", value: 1, extra: true }),
      { kind: "b", value: 1 }
    )

    const decodeUntagged = SchemaParser.decodeUnknownSync(Schema.Union([
      Schema.Struct({ first: Schema.String }),
      Schema.Struct({ second: Schema.String })
    ]))
    Assert.equals(
      decodeUntagged({ first: "a", second: "b" }),
      { first: "a" }
    )

    const decodeOneOf = SchemaParser.decodeUnknownSync(Schema.Union([
      Schema.Struct({ first: Schema.String }),
      Schema.Struct({ second: Schema.String })
    ], { mode: "oneOf" }))
    const error = Assert.throws(() => decodeOneOf({ first: "a", second: "b" }))
    assertSchemaIssueError(error, "Expected exactly one member to match")
  })

  it("compiles optional object properties", () => {
    const decode = SchemaParser.decodeUnknownSync(Schema.Struct({
      required: Schema.String,
      optional: Schema.optionalKey(Schema.Number),
      undefined: Schema.optionalKey(Schema.Undefined)
    }))

    Assert.equals(decode({ required: "a" }), { required: "a" })
    Assert.equals(
      decode({ required: "a", optional: 1, undefined, extra: true }),
      { required: "a", optional: 1, undefined }
    )
    const error = Assert.throws(() => decode({ required: "a", optional: "invalid" }))
    assertSchemaIssueError(error, `Expected number\n  at ["optional"]`)
  })

  it("compiles string records", () => {
    const decode = SchemaParser.decodeUnknownSync(
      Schema.Record(Schema.String, Schema.Struct({ count: Schema.Number }))
    )
    Assert.equals(
      decode({ a: { count: 1 }, b: { count: 2 }, extra: { count: 3, ignored: true } }),
      { a: { count: 1 }, b: { count: 2 }, extra: { count: 3 } }
    )
    const error = Assert.throws(() => decode({ a: { count: "invalid" } }))
    assertSchemaIssueError(error, `Expected number\n  at ["a"]["count"]`)
  })

  it("compiles symbol and template-literal records", () => {
    const symbol = Symbol("key")
    const decodeSymbols = SchemaParser.decodeUnknownSync(Schema.Record(Schema.Symbol, Schema.Number))
    const symbolOutput = decodeSymbols({ text: "ignored", [symbol]: 1 })
    Assert.strictEquals(symbolOutput[symbol], 1)
    Assert.equals(Reflect.ownKeys(symbolOutput), [symbol])

    const decodeTemplates = SchemaParser.decodeUnknownSync(
      Schema.Record(Schema.TemplateLiteral(["data-", Schema.String]), Schema.Number)
    )
    Assert.equals(
      decodeTemplates({ "data-a": 1, ignored: 2, "data-b": 3 }),
      { "data-a": 1, "data-b": 3 }
    )
  })

  it("compiles fixed properties with index signatures", () => {
    const decode = SchemaParser.decodeUnknownSync(
      Schema.StructWithRest(
        Schema.Struct({ fixed: Schema.Trim }),
        [Schema.Record(Schema.String, Schema.String)]
      )
    )
    Assert.equals(decode({ fixed: "  value  ", other: "other" }), { fixed: "value", other: "other" })
  })

  it("compiles decoded index keys", () => {
    const decodeNumbers = SchemaParser.decodeUnknownSync(Schema.Record(Schema.Number, Schema.Number))
    Assert.equals(decodeNumbers({ 1: 1, other: "ignored" }), { 1: 1 })

    const decodeCamelCase = SchemaParser.decodeUnknownSync(
      Schema.Record(
        Schema.String.pipe(Schema.decodeTo(Schema.String, SchemaTransformation.toUpperCase())),
        Schema.Number
      )
    )
    Assert.equals(decodeCamelCase({ a: 1, b: 2 }), { A: 1, B: 2 })
  })

  it("compiles encoding checks", () => {
    const checked = Schema.Struct({ value: Schema.String }).pipe(
      Schema.flip,
      Schema.check(Schema.makeFilter((input) => input.value.length > 1)),
      Schema.flip
    )
    const decode = SchemaParser.decodeUnknownSync(checked)
    Assert.equals(decode({ value: "valid" }), { value: "valid" })
    Assert.throws(() => decode({ value: "" }))
  })

  it("runs checks against decoded output", () => {
    const decodeString = SchemaParser.decodeUnknownSync(
      Schema.String.check(Schema.isMinLength(2))
    )
    Assert.strictEquals(decodeString("ab"), "ab")
    const error = Assert.throws(() => decodeString("a"))
    assertSchemaIssueError(error, "Expected a value with a length of at least 2")

    const decodeObject = SchemaParser.decodeUnknownSync(
      Schema.Struct({ value: Schema.String }).check(Schema.isMaxProperties(1))
    )
    Assert.equals(decodeObject({ value: "a", extra: true }), { value: "a" })
  })

  it("runs compiled type guard checks against decoded output", () => {
    const checked = Schema.Struct({ value: Schema.String }).check(Schema.isMaxProperties(1))
    const isRoot = SchemaParser.is(checked)
    const isNested = SchemaParser.is(Schema.Struct({ nested: checked }))

    Assert.isTrue(isRoot({ value: "a", extra: true }))
    Assert.isTrue(isNested({ nested: { value: "a", extra: true }, extra: true }))
    Assert.isFalse(isNested({ nested: { value: 1 } }))
  })

  it("uses compiled checkpoints around interpreted declarations and transformations", () => {
    const date = new Date(0)
    const decode = SchemaParser.decodeUnknownSync(Schema.Struct({
      date: Schema.instanceOf(Date),
      count: Schema.FiniteFromString
    }))

    const output = decode({ date, count: "1", extra: true })
    Assert.strictEquals(output.date, date)
    Assert.strictEquals(output.count, 1)
    Assert.equals(Reflect.ownKeys(output), ["date", "count"])
  })

  it("uses compiled checkpoints inside root encoding chains", () => {
    const decodeNumber = SchemaParser.decodeUnknownSync(Schema.FiniteFromString)
    Assert.strictEquals(decodeNumber("1"), 1)
    const error = Assert.throws(() => decodeNumber("invalid"))
    assertSchemaIssueError(error, "Expected a finite number")

    const decodeJson = SchemaParser.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ value: Schema.Number }))
    )
    Assert.equals(decodeJson("{\"value\":1,\"extra\":true}"), { value: 1 })
  })

  it("does not replay transformations when a compiled checkpoint fails", () => {
    let sourceChecks = 0
    let firstTransformations = 0
    let secondTransformations = 0
    let checks = 0
    const schema = Schema.Struct({
      value: Schema.String.check(Schema.makeFilter((value) => {
        sourceChecks++
        return value !== "blocked"
      })).pipe(
        Schema.decodeTo(
          Schema.Number.check(Schema.makeFilter((value) => {
            checks++
            return value > 0
          })),
          SchemaTransformation.transform({
            decode: (value) => {
              firstTransformations++
              return Number(value)
            },
            encode: String
          })
        ),
        Schema.decodeTo(
          Schema.String,
          SchemaTransformation.transform({
            decode: (value) => {
              secondTransformations++
              return String(value)
            },
            encode: Number
          })
        )
      )
    })

    Assert.throws(() => SchemaParser.decodeUnknownSync(schema)({ value: "blocked" }))
    Assert.strictEquals(sourceChecks, 1)
    Assert.strictEquals(firstTransformations, 0)
    Assert.strictEquals(secondTransformations, 0)

    sourceChecks = 0
    Assert.throws(() => SchemaParser.decodeUnknownSync(schema)({ value: "-1" }))
    Assert.strictEquals(sourceChecks, 1)
    Assert.strictEquals(firstTransformations, 1)
    Assert.strictEquals(secondTransformations, 0)
    Assert.strictEquals(checks, 1)
  })

  it("preserves mixed causes from interpreted encoding chains", () => {
    const cause = Cause.combine(
      Cause.fail(new SchemaIssue.InvalidValue({ message: "schema issue" })),
      Cause.die(new Error("defect"))
    )
    const schema = Schema.String.pipe(Schema.decode({
      decode: SchemaGetter.transformOptionalEffect(() => Effect.failCause(cause)),
      encode: SchemaGetter.passthrough()
    }))

    const error = Assert.throws(() => SchemaParser.decodeUnknownSync(schema)("value"))
    assert(error instanceof Error)
    Assert.strictEquals(error.message, "Sync adapter can only throw schema issues")
    const issue = Cause.findError(error.cause as Cause.Cause<SchemaIssue.Issue>)
    assert(Result.isSuccess(issue))
    Assert.strictEquals(issue.success._tag, "Encoding")
    assert(Cause.hasDies(error.cause as Cause.Cause<never>))
  })

  it("keeps Suspend parsers lazy", () => {
    interface Category {
      readonly value: string
      readonly children: ReadonlyArray<Category>
    }
    let evaluations = 0
    const schema: Schema.Codec<Category> = Schema.Struct({
      value: Schema.String,
      children: Schema.Array(Schema.suspend((): Schema.Codec<Category> => {
        evaluations++
        return schema
      }))
    })
    const decode = SchemaParser.decodeUnknownSync(schema)

    Assert.equals(decode({ value: "root", children: [] }), { value: "root", children: [] })
    Assert.strictEquals(evaluations, 0)
    Assert.equals(
      decode({ value: "root", children: [{ value: "child", children: [] }] }),
      { value: "root", children: [{ value: "child", children: [] }] }
    )
    Assert.strictEquals(evaluations, 1)
  })

  it("does not replay declaration defects", () => {
    const defect = new Error("declaration defect")
    let runs = 0
    const declaration = Schema.declareConstructor<unknown>()([], () => () => {
      runs++
      return Effect.die(defect)
    })
    const decode = SchemaParser.decodeUnknownSync(Schema.Struct({ declaration }))

    const error = Assert.throws(() => decode({ declaration: "value" }))
    assert(error instanceof Error)
    Assert.strictEquals(error.message, "Sync adapter can only throw schema issues")
    assert(Cause.hasDies(error.cause as Cause.Cause<never>))
    Assert.strictEquals(runs, 1)
  })

  it("inlines nested nullable/optional primitive and literal unions and preserves key order", () => {
    const nullableOptional = <S extends Schema.Constraint>(schema: S) => Schema.optional(Schema.NullOr(schema))
    const schema = Schema.Struct({
      id: Schema.String,
      createdAt: Schema.Finite,
      rowKind: Schema.optional(Schema.Literals(["primary", "secondary"])),
      tags: nullableOptional(Schema.String),
      archivedAt: nullableOptional(Schema.Finite),
      digest: nullableOptional(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))),
      status: Schema.String
    })

    const decode = SchemaParser.decodeUnknownExit(schema)
    const guard = SchemaParser.is(schema)
    const validSha = "a".repeat(64)

    const minimal = decode({ id: "1", createdAt: 100, status: "active" })
    Assert.ok(Exit.isSuccess(minimal))
    Assert.equals(Object.keys(minimal.value), ["id", "createdAt", "status"])
    Assert.isTrue(guard({ id: "1", createdAt: 100, status: "active" }))

    const full = decode({
      id: "2",
      createdAt: 0,
      rowKind: "primary",
      tags: null,
      archivedAt: undefined,
      digest: validSha,
      status: "active"
    })
    Assert.ok(Exit.isSuccess(full))
    Assert.equals(Object.keys(full.value), [
      "id",
      "createdAt",
      "rowKind",
      "tags",
      "archivedAt",
      "digest",
      "status"
    ])
    Assert.isTrue(guard(full.value))

    for (
      const invalid of [
        { id: "3", createdAt: Number.NaN, status: "active" },
        { id: "4", createdAt: Number.POSITIVE_INFINITY, status: "active" },
        { id: "5", createdAt: 10, rowKind: "other", status: "active" },
        { id: "6", createdAt: 10, tags: 123, status: "active" },
        { id: "7", createdAt: 10, archivedAt: Number.NEGATIVE_INFINITY, status: "active" },
        { id: "8", createdAt: 10, digest: "not-a-sha", status: "active" }
      ]
    ) {
      Assert.ok(Exit.isFailure(decode(invalid)))
      Assert.isFalse(guard(invalid))
    }

    Assert.ok(Exit.isSuccess(decode({ id: "3", createdAt: Number.NaN, status: "active" }, { disableChecks: true })))
    Assert.ok(
      Exit.isFailure(decode({ id: "1", createdAt: 100, status: "active", extra: true }, { onExcessProperty: "error" }))
    )
  })

  it("inlines built-in numeric, length, and stateful regex checks with exact semantics", () => {
    const schema = Schema.Struct({
      intPositive: Schema.Int.check(Schema.isGreaterThan(0)),
      bounded: Schema.Number.check(
        Schema.isGreaterThanOrEqualTo(-5),
        Schema.isLessThan(10),
        Schema.isLessThanOrEqualTo(9)
      ),
      lessOnly: Schema.Number.check(Schema.isLessThan(10)),
      lessEqOnly: Schema.Number.check(Schema.isLessThanOrEqualTo(10)),
      label: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(5)),
      between: Schema.String.check(Schema.isBetweenLength(1, 3)),
      globalRegex: Schema.String.check(Schema.isPattern(/^ab$/gu)),
      stickyRegex: Schema.String.check(Schema.isPattern(/ab/yu))
    })

    const decode = SchemaParser.decodeUnknownExit(schema)
    const guard = SchemaParser.is(schema)
    const base = {
      intPositive: 1,
      bounded: 0,
      lessOnly: 5,
      lessEqOnly: 10,
      label: "abc",
      between: "xy",
      globalRegex: "ab",
      stickyRegex: "ab"
    }

    // Repeated calls verify stateful /g and /y regexes reset lastIndex each time.
    Assert.ok(Exit.isSuccess(decode(base)))
    Assert.ok(Exit.isSuccess(decode(base)))
    Assert.isTrue(guard(base))
    Assert.isTrue(guard(base))

    // Order.Number treats NaN as less than finite numbers.
    Assert.ok(Exit.isSuccess(decode({ ...base, lessOnly: Number.NaN })))
    Assert.ok(Exit.isSuccess(decode({ ...base, lessEqOnly: Number.NaN })))
    Assert.isTrue(guard({ ...base, lessOnly: Number.NaN }))
    Assert.isTrue(guard({ ...base, lessEqOnly: Number.NaN }))

    for (
      const invalid of [
        { ...base, intPositive: 0 },
        { ...base, intPositive: 1.5 },
        { ...base, intPositive: Number.MAX_SAFE_INTEGER + 1 },
        { ...base, bounded: -6 },
        { ...base, bounded: 10 },
        { ...base, bounded: Number.NaN },
        { ...base, lessOnly: 10 },
        { ...base, lessEqOnly: 11 },
        { ...base, label: "a" },
        { ...base, label: "abcdef" },
        { ...base, between: "" },
        { ...base, between: "abcd" },
        { ...base, globalRegex: "ac" },
        { ...base, stickyRegex: "xab" }
      ]
    ) {
      Assert.ok(Exit.isFailure(decode(invalid)))
      Assert.isFalse(guard(invalid))
    }

    Assert.ok(Exit.isSuccess(decode({ ...base, intPositive: 0, label: "" }, { disableChecks: true })))
  })

  it("keeps custom filters with unrecognized representations on the runtime path", () => {
    const customPositiveInt = Schema.makeFilter<number>(
      (value) => Number.isSafeInteger(value) && value > 0,
      { representation: { id: "test/positiveInt", payload: null } }
    )
    const customNonZeroFinite = Schema.makeFilter<number>(
      (value) => Number.isFinite(value) && value !== 0,
      { representation: { id: "test/nonZeroFinite", payload: null } }
    )
    const customPattern = Schema.makeFilter<string>(
      (value) => /^[a-z]+$/u.test(value) && value !== "forbidden",
      { representation: { id: "test/token", payload: null } }
    )
    const annotatedBuiltIn = Schema.isInt().annotate({ expected: "custom int" }).abort()

    const schema = Schema.Struct({
      positiveInt: Schema.Number.check(customPositiveInt),
      nullableNonZero: Schema.optional(Schema.NullOr(Schema.Number.check(customNonZeroFinite))),
      token: Schema.String.check(customPattern),
      realInt: Schema.Number.check(annotatedBuiltIn)
    })

    const decode = SchemaParser.decodeUnknownExit(schema)
    const guard = SchemaParser.is(schema)

    Assert.ok(Exit.isSuccess(decode({ positiveInt: 1, nullableNonZero: 5, token: "ok", realInt: -4 })))
    Assert.ok(Exit.isSuccess(decode({ positiveInt: 1, nullableNonZero: null, token: "ok", realInt: 0 })))
    Assert.isTrue(guard({ positiveInt: 1, token: "ok", realInt: 42 }))

    for (
      const invalid of [
        { positiveInt: -1, nullableNonZero: 5, token: "ok", realInt: 1 },
        { positiveInt: 0, nullableNonZero: 5, token: "ok", realInt: 1 },
        { positiveInt: 1, nullableNonZero: 0, token: "ok", realInt: 1 },
        { positiveInt: 1, nullableNonZero: 5, token: "forbidden", realInt: 1 },
        { positiveInt: 1, nullableNonZero: 5, token: "ok", realInt: 1.5 }
      ]
    ) {
      Assert.ok(Exit.isFailure(decode(invalid)))
      Assert.isFalse(guard(invalid))
    }
  })

  it("inlines filters identified by built-in representations", () => {
    let runs = 0
    const filter = Schema.makeFilter<number>((value) => {
      runs++
      return Number.isSafeInteger(value)
    }, { representation: { id: "effect/schema/isInt", payload: null } }).annotate({ expected: "an integer" }).abort()
    const schema = Schema.Struct({ value: Schema.optional(Schema.NullOr(Schema.Number.check(filter))) })
    const decode = SchemaParser.decodeUnknownExit(schema)
    const guard = SchemaParser.is(schema)

    for (const input of [{}, { value: undefined }, { value: null }, { value: -1 }, { value: 42 }]) {
      const result = decode(input)
      Assert.ok(Exit.isSuccess(result))
      Assert.equals(result.value, input)
      Assert.isTrue(guard(input))
    }
    Assert.isFalse(guard({ value: 1.5 }))
    Assert.ok(Exit.isSuccess(decode({ value: 1.5 }, { disableChecks: true })))
    Assert.strictEquals(runs, 0)

    const invalid = decode({ value: 1.5 })
    Assert.ok(Exit.isFailure(invalid))
    Assert.ok(runs > 0)
  })

  it("preserves enum aliases, mixed values, empty enums, and unions with other primitives", () => {
    for (
      const values of [{ open: "open", alias: "open", zero: 0, negative: -1 }, { a: 1, b: 2, c: 3, d: 4, e: 5 }, {}]
    ) {
      const enumeration = Schema.Enum(values)
      const schema = Schema.Struct({ value: enumeration, mixed: Schema.Union([enumeration, Schema.Boolean]) })
      const decode = SchemaParser.decodeUnknownExit(schema)
      const guard = SchemaParser.is(schema)
      for (const value of Object.values(values)) {
        for (const mixed of [value, true, false]) {
          const input = { value, mixed }
          const result = decode(input)
          Assert.ok(Exit.isSuccess(result))
          Assert.equals(result.value, input)
          Assert.isTrue(guard(input))
        }
      }
      for (const value of ["absent", NaN, undefined, null, false]) {
        const input = { value, mixed: true }
        Assert.ok(Exit.isFailure(decode(input)))
        Assert.isFalse(guard(input))
      }
    }
  })

  it("handles Record(String, Unknown) in both is and decode", () => {
    const schema = Schema.Struct({
      id: Schema.optional(Schema.String),
      properties: Schema.Record(Schema.String, Schema.Unknown)
    })
    const decode = SchemaParser.decodeUnknownExit(schema)
    const guard = SchemaParser.is(schema)

    Assert.isTrue(guard({ id: "n1", properties: { a: 1, b: "two" } }))
    Assert.isTrue(guard({ properties: {} }))
    Assert.isFalse(guard({ properties: null }))
    Assert.isFalse(guard({ properties: [] }))
    const decoded = decode({ id: "n1", properties: { a: 1 }, extra: true })
    Assert.ok(Exit.isSuccess(decoded))
    Assert.equals(decoded.value, { id: "n1", properties: { a: 1 } })
    Assert.ok(Exit.isFailure(decode({ id: "n1", properties: {}, extra: true }, { onExcessProperty: "error" })))
  })
})
