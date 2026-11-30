import * as SchemaBinary from "effect/encoding/SchemaBinary"
import * as Schema from "effect/Schema"
import * as SchemaJITCompiler from "effect/schema/SchemaJITCompiler"
import * as SchemaAST from "effect/SchemaAST"
import assert from "node:assert/strict"

const activate = () => {
  const codec = SchemaBinary.toCodec(Schema.Struct({ value: Schema.Number }))
  const encode = Schema.encodeUnknownSync(codec)
  assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(encode({ value: 1 })), { value: 1 })
}

const ordinary = (size: number) => () => {
  activate()
  const schema = Schema.Struct(Object.fromEntries(Array.from({ length: size }, (_, i) => [`field${i}`, Schema.Number])))
  const decode = Schema.decodeUnknownSync(schema)
  const inputs = Array.from(
    { length: 16 },
    (_, n) => Object.fromEntries(Array.from({ length: size }, (_, i) => [`field${i}`, i + n]))
  )
  let index = 0
  return {
    run: () => decode(inputs[index++ & 15]),
    validate: (value: unknown) => assert.deepStrictEqual(value, inputs[(index - 1) & 15])
  }
}

export const ordinarySmall = ordinary(2)
export const ordinaryWide = ordinary(32)

export const checked = () => {
  activate()
  const schema = Schema.Struct({ n: Schema.Number }).check(Schema.makeFilter(({ n }) => n > 0))
  const codec = SchemaBinary.toCodec(schema)
  const encode = Schema.encodeUnknownSync(codec)
  assert.throws(() => encode({ n: -1 }))
  const inputs = Array.from({ length: 16 }, (_, i) => ({ n: i + 1 }))
  const expected = inputs.map((input) => encode(input).slice())
  let index = 0
  return {
    run: () => encode(inputs[index++ & 15]),
    validate: (value: unknown) => assert.deepStrictEqual(value, expected[(index - 1) & 15])
  }
}

export const jitParent = () => {
  const codec = SchemaBinary.toCodec(Schema.Struct({ age: Schema.Number, name: Schema.String }))
  const parent = Schema.Struct({ payload: codec })
  SchemaJITCompiler.enable(SchemaAST.flip(parent.ast))
  const encode = Schema.encodeUnknownSync(parent)
  const inputs = Array.from({ length: 16 }, (_, i) => ({ payload: { age: i + 42, name: `person-${i}` } }))
  const expected = inputs.map((input) => ({ payload: encode(input).payload.slice() }))
  inputs.forEach((input, i) => assert.deepStrictEqual(Schema.decodeUnknownSync(parent)(expected[i]), input))
  let index = 0
  return {
    run: () => encode(inputs[index++ & 15]),
    validate: (value: unknown) => assert.deepStrictEqual(value, expected[(index - 1) & 15])
  }
}

export const jitParentDecode = () => {
  const codec = SchemaBinary.toCodec(Schema.Struct({ age: Schema.Number, name: Schema.String }))
  const parent = Schema.Struct({ payload: codec })
  SchemaJITCompiler.enable(parent.ast)
  const encode = Schema.encodeUnknownSync(parent)
  const decode = Schema.decodeUnknownSync(parent)
  const expected = Array.from({ length: 16 }, (_, i) => ({ payload: { age: i + 42, name: `person-${i}` } }))
  const inputs = expected.map((value) => ({ payload: encode(value).payload.slice() }))
  inputs.forEach((input, i) => assert.deepStrictEqual(decode(input), expected[i]))
  let index = 0
  return {
    run: () => decode(inputs[index++ & 15]),
    validate: (value: unknown) => assert.deepStrictEqual(value, expected[(index - 1) & 15])
  }
}

export const ordinaryFirstAfterBinary = () => {
  activate()
  const input = { age: 42, name: "person" }
  return {
    run: () => Schema.decodeUnknownSync(Schema.Struct({ age: Schema.Number, name: Schema.String }))(input),
    validate: (value: unknown) => assert.deepStrictEqual(value, input)
  }
}

export const codecConstruction = () => ({
  run: () => SchemaBinary.toCodec(Schema.Struct({ age: Schema.Number, name: Schema.String })),
  validate: (value: unknown) => assert(Schema.isSchema(value))
})
