import * as Cause from "effect/Cause"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import * as SchemaAST from "effect/SchemaAST"
import * as SchemaParser from "effect/SchemaParser"
import assert from "node:assert/strict"

const variants = 16
const mask = variants - 1
const numbers = Array.from({ length: variants }, (_, i) => i)
const nullable = Schema.Struct({ value: Schema.optional(Schema.NullOr(Schema.Number)) })
const literals = Schema.Struct({ value: Schema.optional(Schema.Literals(["open", "closed", "pending"])) })
const largeLiteralValues = ["open", "closed", "pending", "draft", "active", "paused", "archived", "deleted"] as const
const largeLiterals = Schema.Struct({ value: Schema.optional(Schema.Literals(largeLiteralValues)) })
const enumValues = { open: "open", alias: "open", closed: "closed", pending: "pending" } as const
const smallEnum = Schema.Struct({ value: Schema.Enum(enumValues) })
const largeEnum = Schema.Struct({
  value: Schema.Enum(Object.fromEntries(largeLiteralValues.map((value) => [value, value])))
})
const numeric = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThan(-10),
  Schema.isGreaterThanOrEqualTo(-5),
  Schema.isLessThan(20),
  Schema.isLessThanOrEqualTo(15)
)
const upperBounds = Schema.Number.check(Schema.isLessThan(16), Schema.isLessThanOrEqualTo(15))
const length = Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(8), Schema.isBetweenLength(3, 6))
const pattern = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
const required = {
  id: Schema.String,
  revision: Schema.Number,
  active: Schema.Boolean,
  score: Schema.Number,
  count: Schema.Number,
  owner: Schema.String,
  createdAt: Schema.Number,
  updatedAt: Schema.Number
}
const optional = { note: Schema.optionalKey(Schema.String) }
const prefix = Schema.Struct({ ...required, ...optional, status: Schema.String })
const optionalFirst = Schema.Struct({ ...optional, ...required, status: Schema.String })
const rows = numbers.map((i) => ({
  id: `row-${i}`,
  revision: i,
  active: i % 2 === 0,
  score: i / 2,
  count: i + 1,
  owner: `user-${i}`,
  createdAt: 1_000 + i,
  updatedAt: 2_000 + i,
  ...(i % 2 === 0 ? { note: `note-${i}` } : {}),
  status: "active"
}))
const unknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const recordInputs = (size: number) =>
  numbers.map((i) =>
    Object.fromEntries(Array.from({ length: size }, (_, j) => [`key${j}`, j % 2 === 0 ? i + j : `value-${i}-${j}`]))
  )
const smallRecords = recordInputs(8)
const largeRecords = recordInputs(256)
const custom = Schema.Number.check(Schema.makeFilter<number>((value) => Number.isSafeInteger(value), {
  representation: { id: "runtimeperf/integer", payload: null }
}))
const largeRequired = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`field${i}`, Schema.Number]))
const prefixLarge = Schema.Struct({ ...largeRequired, ...optional, status: Schema.String })
const largeRows = numbers.map((i) => ({
  ...Object.fromEntries(Array.from({ length: 24 }, (_, j) => [`field${j}`, i + j])),
  ...(i % 2 === 0 ? { note: `note-${i}` } : {}),
  status: "active"
}))

type Scenario = {
  readonly schema: Schema.ConstraintDecoder<unknown>
  readonly inputs: ReadonlyArray<unknown>
  readonly invalid?: boolean
  readonly keys?: ReadonlyArray<string>
}

const scenarios: Record<string, Scenario> = {
  nullable: {
    schema: nullable,
    inputs: numbers.map((i) => i % 4 === 0 ? {} : { value: i % 4 === 1 ? undefined : i % 4 === 2 ? null : i })
  },
  literals: {
    schema: literals,
    inputs: numbers.map((i) => i % 5 === 0 ? {} : { value: [undefined, "open", "closed", "pending"][i % 4] })
  },
  largeLiterals: { schema: largeLiterals, inputs: numbers.map((i) => ({ value: largeLiteralValues[i % 8] })) },
  smallEnum: { schema: smallEnum, inputs: numbers.map((i) => ({ value: ["open", "closed", "pending"][i % 3] })) },
  largeEnum: { schema: largeEnum, inputs: numbers.map((i) => ({ value: largeLiteralValues[i % 8] })) },
  numeric: { schema: numeric, inputs: numbers },
  upperBounds: { schema: upperBounds, inputs: numbers.map((i) => i === 0 ? NaN : i === 1 ? -Infinity : i - 2) },
  length: { schema: length, inputs: numbers.map((i) => `v${i}`.padEnd(3 + i % 4, "x")) },
  pattern: { schema: pattern, inputs: numbers.map((i) => i.toString(16).repeat(64)) },
  prefix: { schema: prefix, inputs: rows, keys: Object.keys(prefix.fields) },
  optionalFirst: { schema: optionalFirst, inputs: rows, keys: Object.keys(optionalFirst.fields) },
  recordSmall: { schema: unknownRecord, inputs: smallRecords },
  recordLarge: { schema: unknownRecord, inputs: largeRecords },
  custom: { schema: custom, inputs: numbers },
  numericInvalid: { schema: numeric, inputs: numbers.map((i) => i + 0.5), invalid: true },
  prefixLarge: { schema: prefixLarge, inputs: largeRows, keys: Object.keys(prefixLarge.fields) }
}

export const targets = Object.values(scenarios).flatMap(({ schema }) => [
  { ast: schema.ast, operations: ["decode"] as const },
  { ast: SchemaAST.toType(schema.ast), operations: ["is"] as const }
])
export const roots = targets.map((target) => target.ast)

const fixture = (name: string, operation: "decode" | "is") => {
  const { schema, inputs, invalid, keys } = scenarios[name]
  let index = 0
  const parse = operation === "is" ? SchemaParser.is(schema) : SchemaParser.decodeUnknownExit(schema)
  const run = () => parse(inputs[index++ & mask])
  const validate = (result: unknown) => {
    if (operation === "is") {
      assert.equal(result, !invalid)
    } else {
      assert.ok(Exit.isExit(result))
      if (invalid) {
        assert.ok(Exit.isFailure(result))
        assert.ok(Cause.hasFails(result.cause))
        assert.equal(Cause.hasDies(result.cause), false)
      } else {
        assert.ok(Exit.isSuccess(result))
        const input = inputs[(index - 1) & mask]
        assert.deepEqual(result.value, input)
        if (keys !== undefined) {
          assert.deepEqual(
            Object.keys(result.value as object),
            keys.filter((key) => Object.hasOwn(input as object, key))
          )
        }
      }
    }
  }
  for (let i = 0; i < variants; i++) validate(run())
  return { run, validate }
}

export const nullableDecode = () => fixture("nullable", "decode")
export const nullableIs = () => fixture("nullable", "is")
export const literalsDecode = () => fixture("literals", "decode")
export const literalsIs = () => fixture("literals", "is")
export const largeLiteralsDecode = () => fixture("largeLiterals", "decode")
export const largeLiteralsIs = () => fixture("largeLiterals", "is")
export const smallEnumDecode = () => fixture("smallEnum", "decode")
export const smallEnumIs = () => fixture("smallEnum", "is")
export const largeEnumDecode = () => fixture("largeEnum", "decode")
export const largeEnumIs = () => fixture("largeEnum", "is")
export const numericDecode = () => fixture("numeric", "decode")
export const numericIs = () => fixture("numeric", "is")
export const upperBoundsDecode = () => fixture("upperBounds", "decode")
export const upperBoundsIs = () => fixture("upperBounds", "is")
export const lengthDecode = () => fixture("length", "decode")
export const lengthIs = () => fixture("length", "is")
export const patternDecode = () => fixture("pattern", "decode")
export const patternIs = () => fixture("pattern", "is")
export const prefixDecode = () => fixture("prefix", "decode")
export const prefixLargeDecode = () => fixture("prefixLarge", "decode")
export const optionalFirstDecode = () => fixture("optionalFirst", "decode")
export const recordSmallIs = () => fixture("recordSmall", "is")
export const recordLargeIs = () => fixture("recordLarge", "is")
export const recordLargeDecode = () => fixture("recordLarge", "decode")
export const customIs = () => fixture("custom", "is")
export const numericInvalidDecode = () => fixture("numericInvalid", "decode")
export const numericInvalidIs = () => fixture("numericInvalid", "is")
