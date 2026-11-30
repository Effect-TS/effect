import * as SchemaBinary from "effect/encoding/SchemaBinary"
import * as Schema from "effect/Schema"
import assert from "node:assert/strict"

interface Tree {
  readonly value: number
  readonly children: ReadonlyArray<Tree>
}

const makeTree = () => {
  const tree: Schema.Codec<Tree> = Schema.suspend(() =>
    Schema.Struct({ value: Schema.Number, children: Schema.Array(tree) })
  )
  return tree
}

const fields = Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`field${index}`, Schema.Number]))
const fixtures = {
  scalar: {
    schema: () => Schema.Number.annotate({ title: "scalar" }),
    value: (index: number) => index + 42
  },
  small: {
    schema: () => Schema.Struct({ age: Schema.Number, name: Schema.String }),
    value: (index: number) => ({ age: index + 42, name: `person-${index}` })
  },
  checked: {
    schema: () =>
      Schema.Struct({
        age: Schema.Number.check(Schema.makeFilter((n) => n >= 0 && Number.isInteger(n))),
        name: Schema.String
      }),
    value: (index: number) => ({ age: index + 42, name: `person-${index}` })
  },
  transformed: {
    schema: () => Schema.Struct({ age: Schema.NumberFromString, name: Schema.String }),
    value: (index: number) => ({ age: index + 42, name: `person-${index}` })
  },
  wide: {
    schema: () => Schema.Struct(fields),
    value: (index: number) => Object.fromEntries(Object.keys(fields).map((key, field) => [key, index + field]))
  },
  rest: {
    schema: () => Schema.StructWithRest(Schema.Struct(fields), [Schema.Record(Schema.String, Schema.Number)]),
    value: (index: number) => ({
      ...Object.fromEntries(Object.keys(fields).map((key, field) => [key, index + field])),
      extra: index
    })
  },
  recursive: {
    schema: makeTree,
    value: (index: number): Tree => ({
      value: index,
      children: Array.from({ length: 4 }, (_, child) => ({ value: index + child, children: [] }))
    })
  }
}

const validationCase = (
  name: keyof typeof fixtures,
  operation: "encode" | "decode",
  first = false,
  strict = false
) =>
() => {
  const fixture = fixtures[name]
  const codec = SchemaBinary.toCodec(fixture.schema())
  const options = strict ? { onExcessProperty: "error" } as const : undefined
  const encode = Schema.encodeUnknownSync(codec, options)
  const decode = Schema.decodeUnknownSync(codec)
  const encodeStrings = name === "transformed"
    ? SchemaBinary.encodeUnknownSync(Schema.Struct({ age: Schema.String, name: Schema.String }))
    : undefined
  if (name === "checked") {
    const invalid = { age: -1, name: "person-invalid" }
    assert.throws(() => encode(invalid))
    const unchecked = SchemaBinary.encodeUnknownSync(fixtures.small.schema())(invalid).slice()
    assert.throws(() => decode(unchecked))
  }
  const inputs = Array.from({ length: 16 }, (_, index) => {
    const value = fixture.value(index)
    const bytes = encode(value).slice()
    if (encodeStrings) {
      const expected = fixtures.transformed.value(index)
      assert.deepStrictEqual(bytes, encodeStrings({ ...expected, age: String(expected.age) }))
    }
    assert.deepStrictEqual(decode(bytes), value)
    return { value, bytes }
  })
  let index = 0
  const run = operation === "encode"
    ? () => encode(inputs[index++ & 15].value)
    : () => decode(inputs[index++ & 15].bytes)
  return {
    run: first
      ? () => {
        // Fresh schema identity prevents codec and parser caches from warming.
        const fresh = SchemaBinary.toCodec(fixture.schema())
        const input = inputs[index++ & 15]
        return operation === "encode"
          ? Schema.encodeUnknownSync(fresh, options)(input.value)
          : Schema.decodeUnknownSync(fresh)(input.bytes)
      }
      : run,
    validate: (result: unknown) => {
      const input = inputs[(index - 1) & 15]
      assert.deepStrictEqual(result, operation === "encode" ? input.bytes : input.value)
    }
  }
}

export const scalarEncode = validationCase("scalar", "encode")
export const scalarDecode = validationCase("scalar", "decode")
export const scalarFirstEncode = validationCase("scalar", "encode", true)
export const scalarFirstDecode = validationCase("scalar", "decode", true)
export const smallEncode = validationCase("small", "encode")
export const smallDecode = validationCase("small", "decode")
export const smallFirstEncode = validationCase("small", "encode", true)
export const smallFirstDecode = validationCase("small", "decode", true)
export const smallStrictEncode = validationCase("small", "encode", false, true)
export const checkedEncode = validationCase("checked", "encode")
export const checkedDecode = validationCase("checked", "decode")
export const transformedEncode = validationCase("transformed", "encode")
export const transformedDecode = validationCase("transformed", "decode")
export const wideEncode = validationCase("wide", "encode")
export const wideDecode = validationCase("wide", "decode")
export const wideFirstEncode = validationCase("wide", "encode", true)
export const wideFirstDecode = validationCase("wide", "decode", true)
export const wideStrictEncode = validationCase("wide", "encode", false, true)
export const restEncode = validationCase("rest", "encode")
export const restDecode = validationCase("rest", "decode")
export const restFirstEncode = validationCase("rest", "encode", true)
export const restFirstDecode = validationCase("rest", "decode", true)
export const restStrictEncode = validationCase("rest", "encode", false, true)
export const recursiveEncode = validationCase("recursive", "encode")
export const recursiveDecode = validationCase("recursive", "decode")
export const recursiveFirstEncode = validationCase("recursive", "encode", true)
export const recursiveFirstDecode = validationCase("recursive", "decode", true)
export const recursiveStrictEncode = validationCase("recursive", "encode", false, true)
