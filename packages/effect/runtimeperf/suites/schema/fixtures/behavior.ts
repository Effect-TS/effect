import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import * as SchemaIssue from "effect/SchemaIssue"
import * as SchemaParser from "effect/SchemaParser"
import * as SchemaTransformation from "effect/SchemaTransformation"
import assert from "node:assert/strict"

const decodeCase = (schema, input, success, options) => () => {
  const run = Schema.decodeUnknownExit(schema, options)
  const expected = structuredClone(input)
  return {
    run: () => run(input),
    validate: (result) => {
      assert.equal(result._tag, success ? "Success" : "Failure")
      if (success) assert.deepEqual(result.value, expected)
      else assert(Schema.isSchemaError(Cause.squash(result.cause)))
    }
  }
}

const decodeParserCase = (schema, input, success, options) => () => {
  const run = SchemaParser.decodeUnknownExit(schema, options)
  const isOutput = success ? Schema.is(schema) : undefined
  return {
    run: () => run(input),
    validate: (result) => {
      assert.equal(result._tag, success ? "Success" : "Failure")
      if (success) assert.equal(isOutput(result.value), true)
      else assert(SchemaIssue.isIssue(Cause.squash(result.cause)))
    }
  }
}

const checkedString = Schema.String
  .check(Schema.isMinLength(2))
  .check(Schema.isPattern(/^[a-z]+$/))

export const checksInvalidFirst = decodeParserCase(checkedString, "", false)
export const checksInvalidLast = decodeParserCase(checkedString, "runtime-perf", false)

const encodingCheckedString = Schema.String.pipe(
  Schema.flip,
  Schema.check(Schema.isMinLength(2)),
  Schema.flip
)

export const encodingCheckValid = () => decodeUnchangedCase(encodingCheckedString, "runtimeperf")

const templateLiteralLinear = Schema.TemplateLiteralParser([
  "prefix-",
  Schema.String,
  "-middle-",
  Schema.Number,
  "-suffix"
])

export const templateLiteralLinearValid = decodeParserCase(
  templateLiteralLinear,
  "prefix-value-middle-123-suffix",
  true
)
export const templateLiteralLinearInvalid = decodeParserCase(
  templateLiteralLinear,
  "prefix-value-middle-invalid",
  false
)

const expectedCase = (parse, input, expected) => ({
  run: () => parse(input),
  validate: (result) => {
    assert.equal(result._tag, "Success")
    assert.deepEqual(result.value, expected)
  }
})

const decodeExpectedCase = (schema, input, expected, options) =>
  expectedCase(SchemaParser.decodeUnknownExit(schema, options), input, expected)

const templateLiteralParserCase = (parts, input, expected) => () =>
  decodeExpectedCase(Schema.TemplateLiteralParser(parts), input, expected)

export const templateLiteralAdjacentNumbersValid = templateLiteralParserCase(
  [Schema.String, "/", Schema.Number, Schema.Number],
  "events/daily/1234",
  ["events/daily", "/", 123, 4]
)

export const templateLiteralNumberWithUnit = templateLiteralParserCase(
  [Schema.Number, Schema.String],
  "12.5 kilograms",
  [12.5, " kilograms"]
)

const weightPrefix = "warehouse/receiving/measurements/weight/"
export const templateLiteralPrefixedNumberWithUnit = templateLiteralParserCase(
  [weightPrefix, Schema.Number, Schema.String],
  weightPrefix + "12.5 kilograms",
  [weightPrefix, 12.5, " kilograms"]
)

const shipmentUnit = " kilograms per shipment"
export const templateLiteralPrefixedNumberWithLongUnit = templateLiteralParserCase(
  [weightPrefix, Schema.Number, Schema.String],
  weightPrefix + "12.5" + shipmentUnit,
  [weightPrefix, 12.5, shipmentUnit]
)

const tenantWeightPath = "/" + weightPrefix
export const templateLiteralTenantNumberWithLongUnit = templateLiteralParserCase(
  [Schema.String, tenantWeightPath, Schema.Number, Schema.String],
  "north" + tenantWeightPath + "12.5" + shipmentUnit,
  ["north", tenantWeightPath, 12.5, shipmentUnit]
)

const labels = ":section".repeat(20)
export const templateLiteralRepeatedLabels = templateLiteralParserCase(
  [Schema.String, ":", Schema.Number, Schema.String],
  "weight:12.5" + labels,
  ["weight", ":", 12.5, labels]
)

export const templateLiteralStringLabels = templateLiteralParserCase(
  [Schema.String, ":", Schema.String, ":end", Schema.String],
  "warehouse:weight:end" + labels,
  ["warehouse", ":", "weight", ":end", labels]
)

const templateLiteralBacktracking = Schema.TemplateLiteralParser([
  Schema.String,
  ":",
  Schema.NonEmptyString,
  "x"
])

export const templateLiteralBacktrackingValid = decodeParserCase(
  templateLiteralBacktracking,
  "a:b:x",
  true
)
export const templateLiteralBacktrackingInvalid = decodeParserCase(
  templateLiteralBacktracking,
  "a:x",
  false
)

export const templateLiteralTransformedValid = decodeParserCase(
  Schema.TemplateLiteralParser([Schema.FiniteFromString, "a", Schema.NonEmptyString]),
  "100ab23a",
  true
)

const templateLiteralRecordInput = Object.fromEntries(
  Array.from({ length: 32 }, (_, index) => [`field-${index}`, `value${index}`])
)

export const templateLiteralRecord32Valid = decodeParserCase(
  Schema.Record(Schema.TemplateLiteral(["field-", Schema.Number]), Schema.String),
  templateLiteralRecordInput,
  true
)

export const transformationDecodeValid = () => decodeExpectedCase(Schema.FiniteFromString, "123", 123)
export const transformationDecodeInvalid = decodeParserCase(Schema.FiniteFromString, "invalid", false)
export const transformationEncodeValid = () =>
  expectedCase(SchemaParser.encodeUnknownExit(Schema.FiniteFromString), 123, "123")

export const transformationOptionalPresent = () => {
  const schema = Schema.String.pipe(Schema.decode(SchemaTransformation.transformOptional({
    decode: (input) => Option.isNone(input) ? Option.some("default") : Option.some(input.value.trim()),
    encode: (input) => input
  })))
  return decodeExpectedCase(schema, " value ", "value")
}

const makeEncodingChain = (size) => {
  let schema = Schema.FiniteFromString
  for (let i = 1; i < size; i++) {
    schema = Schema.String.pipe(
      Schema.decodeTo(schema, SchemaTransformation.passthrough())
    )
  }
  return schema
}

const encodingChain8 = makeEncodingChain(8)

export const encodingChain8DecodeValid = () => decodeExpectedCase(encodingChain8, "123", 123)
export const encodingChain8DecodeInvalid = decodeParserCase(encodingChain8, "invalid", false)
export const encodingChain8EncodeValid = () => expectedCase(SchemaParser.encodeUnknownExit(encodingChain8), 123, "123")

export const transformedKeyRecordValid = () => {
  const key = Schema.String.pipe(Schema.decode(SchemaTransformation.snakeToCamel()))
  const input = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`field_${i}_value`, `value${i}`]))
  const expected = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`field${i}Value`, `value${i}`]))
  return decodeExpectedCase(Schema.Record(key, Schema.String), input, expected)
}

const decodeUnchangedCase = (schema, input, options) =>
  decodeExpectedCase(schema, input, structuredClone(input), options)

export const singleFieldStruct = () => decodeUnchangedCase(Schema.Struct({ id: Schema.String }), { id: "1" })
export const singleFieldStructArray = () =>
  decodeUnchangedCase(
    Schema.Array(Schema.Struct({ id: Schema.String })),
    Array.from({ length: 6 }, (_, index) => ({ id: String(index) }))
  )
export const nestedRecord = () =>
  decodeUnchangedCase(
    Schema.Record(Schema.String, Schema.Struct({ id: Schema.String, name: Schema.String })),
    { user: { id: "1", name: "Ada" } }
  )

const optionalStruct = Schema.Struct({
  required: Schema.String,
  optionalKey: Schema.optionalKey(Schema.String),
  optionalValue: Schema.optional(Schema.String)
})

export const optionalValid = decodeCase(optionalStruct, { required: "value" }, true)
export const optionalPresentValid = decodeCase(
  optionalStruct,
  { required: "value", optionalKey: "key", optionalValue: "value" },
  true
)
export const optionalPresentInvalid = decodeCase(optionalStruct, { required: "value", optionalKey: 1 }, false)

const makeSuspendedString = () =>
  Schema.String.pipe(Schema.decode({
    decode: SchemaGetter.transformOptionalEffect((input) =>
      Effect.suspend(() => Effect.succeed(Option.map(input, (s) => "decoded-" + s)))
    ),
    encode: SchemaGetter.passthrough()
  }))

const makeRecordInput = (size, prefix = "") =>
  Object.fromEntries(Array.from({ length: size }, (_, i) => [`field${i}`, `${prefix}value${i}`]))

const suspendedObjectCase = (all) => () => {
  const value = makeSuspendedString()
  const fields = Object.fromEntries(
    Array.from({ length: 32 }, (_, i) => [`field${i}`, all || i === 16 ? value : Schema.String])
  )
  const expected = makeRecordInput(32, all ? "decoded-" : "")
  if (!all) expected.field16 = "decoded-value16"
  return decodeExpectedCase(Schema.Struct(fields), makeRecordInput(32), expected, all ? { concurrency: 4 } : undefined)
}

export const object32SuspendedMiddleValid = suspendedObjectCase(false)
export const object32SuspendedConcurrent4 = suspendedObjectCase(true)

export const array32SuspendedConcurrent4 = () => {
  const input = Array.from({ length: 32 }, (_, i) => `value${i}`)
  return decodeExpectedCase(Schema.Array(makeSuspendedString()), input, input.map((s) => "decoded-" + s), {
    concurrency: 4
  })
}

const stringRecordCase = (size, options) => () =>
  decodeUnchangedCase(Schema.Record(Schema.String, Schema.String), makeRecordInput(size), options)

export const record8Concurrent4 = stringRecordCase(8, { concurrency: 4 })
export const record32ValidAll = stringRecordCase(32, { errors: "all" })
export const record32Ignore = stringRecordCase(32, { onExcessProperty: "ignore" })
export const record32Strict = stringRecordCase(32, { onExcessProperty: "error" })

const suspendedRecordCase = (options) => () =>
  decodeExpectedCase(
    Schema.Record(Schema.String, makeSuspendedString()),
    makeRecordInput(32),
    makeRecordInput(32, "decoded-"),
    options
  )

export const record32Suspended = suspendedRecordCase()
export const record32SuspendedConcurrent4 = suspendedRecordCase({ concurrency: 4 })

const literal2 = Schema.Literals(["value0", "value1"])
const literal100 = Schema.Literals(Array.from({ length: 100 }, (_, index) => `value${index}`))
const literalWithFallback = (fallback = Schema.NonEmptyString) =>
  Schema.Union([
    Schema.Literal("pending"),
    Schema.Literal("active"),
    Schema.Literal("disabled"),
    fallback
  ])
const homogeneousUnion100 = Schema.Union(
  Array.from(
    { length: 100 },
    (_, index) => Schema.String.check(Schema.makeFilter((value) => value === `value${index}`))
  )
)
const tagged2 = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("a"), value: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("b"), value: Schema.String })
])

export const literal2ValidLast = () => decodeUnchangedCase(literal2, "value1")
export const literal100ValidFirst = () => decodeUnchangedCase(literal100, "value0")
export const literalWithFallbackValid = () => {
  // Both branches accept the input. Make a wrong choice visible in the output.
  const fallback = Schema.String.pipe(Schema.decode(SchemaTransformation.toUpperCase()))
  return decodeUnchangedCase(literalWithFallback(fallback), "disabled")
}
export const literalWithFallbackOnly = () => decodeUnchangedCase(literalWithFallback(), "custom")
export const literalWithFallbackInvalid = () => {
  const decode = SchemaParser.decodeUnknownExit(literalWithFallback())
  return {
    run: () => decode(""),
    validate: (result) => {
      assert.equal(result._tag, "Failure")
      const issue = Cause.squash(result.cause)
      assert(SchemaIssue.isIssue(issue))
      assert.equal(issue._tag, "AnyOf")
      assert.equal(issue.issues.length, 1)
      assert.equal(issue.issues[0].ast, Schema.NonEmptyString.ast)
    }
  }
}
export const homogeneousUnion100Invalid = decodeParserCase(homogeneousUnion100, "missing", false)
export const tagged2ValidLast = () => decodeUnchangedCase(tagged2, { kind: "b", value: "value" })
export const taggedWithFallbackValid = () => {
  const schema = Schema.Union([
    Schema.Struct({ kind: Schema.Literal("a"), value: Schema.String }),
    Schema.Struct({ value: Schema.String })
  ])
  return decodeUnchangedCase(schema, { kind: "a", value: "value" })
}

const recursiveTree = Schema.Struct({
  value: Schema.String,
  children: Schema.Array(Schema.suspend(() => recursiveTree))
})

const makeTree = (depth) =>
  depth === 0
    ? { value: "leaf", children: [] }
    : { value: `node${depth}`, children: [makeTree(depth - 1)] }

export const recursiveTreeDepth16Valid = decodeCase(recursiveTree, makeTree(16), true)
