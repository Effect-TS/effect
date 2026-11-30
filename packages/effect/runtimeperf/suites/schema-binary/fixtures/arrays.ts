import * as SchemaBinary from "effect/encoding/SchemaBinary"
import * as Schema from "effect/Schema"
import assert from "node:assert/strict"

const arrayCase = (
  length: number,
  operation: "encode" | "decode",
  { direct = false, fingerprint = false, optional = false, scale = Math.PI }: {
    readonly direct?: boolean
    readonly fingerprint?: boolean
    readonly optional?: boolean
    readonly scale?: number
  } = {}
) =>
() => {
  const schema = Schema.Array(optional ? Schema.optionalKey(Schema.Number) : Schema.Number)
  const codec = SchemaBinary.toCodec(schema, { fingerprint })
  const encode = direct ? SchemaBinary.encodeUnknownSync(schema, { fingerprint }) : Schema.encodeUnknownSync(codec)
  const decode = Schema.decodeUnknownSync(codec)
  const parser = SchemaBinary.parser(schema, { fingerprint })
  const inputs = Array.from({ length: 16 }, (_, index) => {
    const value = Array.from({ length }, (_, i) => (i + index + 1) * scale)
    const bytes = encode(value).slice()
    assert.deepStrictEqual(decode(bytes), value)
    assert.deepStrictEqual(parser.feedSync(bytes), [value])
    return { value, bytes }
  })
  let index = 0
  return {
    run: operation === "encode"
      ? () => encode(inputs[index++ & 15].value)
      : direct
      ? () => parser.feedSync(inputs[index++ & 15].bytes)
      : () => decode(inputs[index++ & 15].bytes),
    validate: (result: unknown) => {
      const input = inputs[(index - 1) & 15]
      assert.deepStrictEqual(result, operation === "encode" ? input.bytes : direct ? [input.value] : input.value)
    }
  }
}

export const f64SmallEncode = arrayCase(32, "encode")
export const f64SmallDecode = arrayCase(32, "decode")
export const f64SmallDirectEncode = arrayCase(32, "encode", { direct: true })
export const f64SmallDirectDecode = arrayCase(32, "decode", { direct: true })
export const f64LargeEncode = arrayCase(1024, "encode")
export const f64LargeDecode = arrayCase(1024, "decode")
export const f64LargeDirectEncode = arrayCase(1024, "encode", { direct: true })
export const f64LargeDirectDecode = arrayCase(1024, "decode", { direct: true })
export const f64FingerprintEncode = arrayCase(1024, "encode", { fingerprint: true })
export const f64FingerprintDecode = arrayCase(1024, "decode", { fingerprint: true })
export const varintEncode = arrayCase(1024, "encode", { scale: 1 })
export const varintDecode = arrayCase(1024, "decode", { scale: 1 })
export const decimalEncode = arrayCase(1024, "encode", { scale: 0.125 })
export const decimalDecode = arrayCase(1024, "decode", { scale: 0.125 })
export const optionalEncode = arrayCase(1024, "encode", { optional: true })
export const optionalDecode = arrayCase(1024, "decode", { optional: true })
