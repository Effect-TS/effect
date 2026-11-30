import * as SchemaBinary from "effect/encoding/SchemaBinary"
import * as Schema from "effect/Schema"
import assert from "node:assert/strict"

const fixtureCount = 256

// Compare integer checks and wire encodings with ordinary codec validation.
const Int = Schema.Struct({
  version: Schema.Int,
  offset: Schema.Int,
  sequence: Schema.BigInt,
  timestamp: Schema.BigInt
})

const Number_ = Schema.Struct({
  version: Schema.Number,
  offset: Schema.Number,
  sequence: Schema.BigInt,
  timestamp: Schema.BigInt
})

const Fixed = Schema.Struct({
  version: SchemaBinary.uint32,
  offset: SchemaBinary.int32,
  sequence: SchemaBinary.uint64,
  timestamp: SchemaBinary.int64
})

interface Packet {
  readonly version: number
  readonly offset: number
  readonly sequence: bigint
  readonly timestamp: bigint
}

// Deterministic xorshift32, so every run sees the same fixtures.
let seed = 0x9E3779B9
const next32 = (): number => {
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  return seed >>> 0
}
const next64 = (): bigint => (BigInt(next32()) << BigInt(32)) | BigInt(next32())

const fixtures = {
  small: Array.from({ length: fixtureCount }, (_, i): Packet => ({
    version: i % 4,
    offset: (i % 16) - 8,
    sequence: BigInt(i),
    timestamp: BigInt((i % 32) - 16)
  })),
  "full-range": Array.from({ length: fixtureCount }, (): Packet => ({
    version: next32(),
    offset: next32() | 0,
    sequence: next64(),
    timestamp: BigInt.asIntN(64, next64())
  }))
}

const schemas = { int: Int, number: Number_, fixed: Fixed }

const integerCase = (
  fixture: keyof typeof fixtures,
  fingerprint: boolean,
  shape: "frame" | "array",
  schema: keyof typeof schemas,
  operation: "encode" | "decode"
) =>
() => {
  const packets = fixtures[fixture]
  const codec = SchemaBinary.toCodec(shape === "array" ? Schema.Array(schemas[schema]) : schemas[schema], {
    fingerprint
  })
  const encode = Schema.encodeUnknownSync(codec)
  const decode = Schema.decodeUnknownSync(codec)
  const values = shape === "array" ? [packets] : packets
  const frames = values.map((value) => encode(value).slice())
  frames.forEach((frame, index) => assert.deepStrictEqual(decode(frame), values[index]))
  return {
    run: operation === "encode"
      ? () => {
        let last: unknown
        for (let index = 0; index < values.length; index++) last = encode(values[index])
        return last
      }
      : () => {
        let last: unknown
        for (let index = 0; index < frames.length; index++) last = decode(frames[index])
        return last
      },
    validate: (result: unknown) =>
      assert.deepStrictEqual(result, operation === "encode" ? frames.at(-1) : values.at(-1))
  }
}

export const integerSizes = () => {
  const rows = []
  for (const [fixture, packets] of Object.entries(fixtures)) {
    for (const fingerprint of [false, true]) {
      for (const [schema, type] of Object.entries(schemas)) {
        for (const shape of ["frame", "array"] as const) {
          const encode = Schema.encodeUnknownSync(
            SchemaBinary.toCodec(shape === "array" ? Schema.Array(type) : type, { fingerprint })
          )
          const bytes = shape === "array"
            ? encode(packets).length
            : packets.reduce((sum, packet) => sum + encode(packet).length, 0)
          rows.push({
            fixture,
            fingerprint,
            schema,
            shape,
            packets: packets.length,
            bytes,
            bytesPerPacket: bytes / packets.length
          })
        }
      }
    }
  }
  return rows
}

export const integersSmallDefaultFrameIntEncode = integerCase("small", false, "frame", "int", "encode")
export const integersSmallDefaultFrameIntDecode = integerCase("small", false, "frame", "int", "decode")
export const integersSmallDefaultFrameNumberEncode = integerCase("small", false, "frame", "number", "encode")
export const integersSmallDefaultFrameNumberDecode = integerCase("small", false, "frame", "number", "decode")
export const integersSmallDefaultFrameFixedEncode = integerCase("small", false, "frame", "fixed", "encode")
export const integersSmallDefaultFrameFixedDecode = integerCase("small", false, "frame", "fixed", "decode")
export const integersSmallDefaultArrayIntEncode = integerCase("small", false, "array", "int", "encode")
export const integersSmallDefaultArrayIntDecode = integerCase("small", false, "array", "int", "decode")
export const integersSmallDefaultArrayNumberEncode = integerCase("small", false, "array", "number", "encode")
export const integersSmallDefaultArrayNumberDecode = integerCase("small", false, "array", "number", "decode")
export const integersSmallDefaultArrayFixedEncode = integerCase("small", false, "array", "fixed", "encode")
export const integersSmallDefaultArrayFixedDecode = integerCase("small", false, "array", "fixed", "decode")
export const integersSmallFingerprintFrameIntEncode = integerCase("small", true, "frame", "int", "encode")
export const integersSmallFingerprintFrameIntDecode = integerCase("small", true, "frame", "int", "decode")
export const integersSmallFingerprintFrameNumberEncode = integerCase("small", true, "frame", "number", "encode")
export const integersSmallFingerprintFrameNumberDecode = integerCase("small", true, "frame", "number", "decode")
export const integersSmallFingerprintFrameFixedEncode = integerCase("small", true, "frame", "fixed", "encode")
export const integersSmallFingerprintFrameFixedDecode = integerCase("small", true, "frame", "fixed", "decode")
export const integersSmallFingerprintArrayIntEncode = integerCase("small", true, "array", "int", "encode")
export const integersSmallFingerprintArrayIntDecode = integerCase("small", true, "array", "int", "decode")
export const integersSmallFingerprintArrayNumberEncode = integerCase("small", true, "array", "number", "encode")
export const integersSmallFingerprintArrayNumberDecode = integerCase("small", true, "array", "number", "decode")
export const integersSmallFingerprintArrayFixedEncode = integerCase("small", true, "array", "fixed", "encode")
export const integersSmallFingerprintArrayFixedDecode = integerCase("small", true, "array", "fixed", "decode")
export const integersFullRangeDefaultFrameIntEncode = integerCase("full-range", false, "frame", "int", "encode")
export const integersFullRangeDefaultFrameIntDecode = integerCase("full-range", false, "frame", "int", "decode")
export const integersFullRangeDefaultFrameNumberEncode = integerCase("full-range", false, "frame", "number", "encode")
export const integersFullRangeDefaultFrameNumberDecode = integerCase("full-range", false, "frame", "number", "decode")
export const integersFullRangeDefaultFrameFixedEncode = integerCase("full-range", false, "frame", "fixed", "encode")
export const integersFullRangeDefaultFrameFixedDecode = integerCase("full-range", false, "frame", "fixed", "decode")
export const integersFullRangeDefaultArrayIntEncode = integerCase("full-range", false, "array", "int", "encode")
export const integersFullRangeDefaultArrayIntDecode = integerCase("full-range", false, "array", "int", "decode")
export const integersFullRangeDefaultArrayNumberEncode = integerCase("full-range", false, "array", "number", "encode")
export const integersFullRangeDefaultArrayNumberDecode = integerCase("full-range", false, "array", "number", "decode")
export const integersFullRangeDefaultArrayFixedEncode = integerCase("full-range", false, "array", "fixed", "encode")
export const integersFullRangeDefaultArrayFixedDecode = integerCase("full-range", false, "array", "fixed", "decode")
export const integersFullRangeFingerprintFrameIntEncode = integerCase("full-range", true, "frame", "int", "encode")
export const integersFullRangeFingerprintFrameIntDecode = integerCase("full-range", true, "frame", "int", "decode")
export const integersFullRangeFingerprintFrameNumberEncode = integerCase(
  "full-range",
  true,
  "frame",
  "number",
  "encode"
)
export const integersFullRangeFingerprintFrameNumberDecode = integerCase(
  "full-range",
  true,
  "frame",
  "number",
  "decode"
)
export const integersFullRangeFingerprintFrameFixedEncode = integerCase("full-range", true, "frame", "fixed", "encode")
export const integersFullRangeFingerprintFrameFixedDecode = integerCase("full-range", true, "frame", "fixed", "decode")
export const integersFullRangeFingerprintArrayIntEncode = integerCase("full-range", true, "array", "int", "encode")
export const integersFullRangeFingerprintArrayIntDecode = integerCase("full-range", true, "array", "int", "decode")
export const integersFullRangeFingerprintArrayNumberEncode = integerCase(
  "full-range",
  true,
  "array",
  "number",
  "encode"
)
export const integersFullRangeFingerprintArrayNumberDecode = integerCase(
  "full-range",
  true,
  "array",
  "number",
  "decode"
)
export const integersFullRangeFingerprintArrayFixedEncode = integerCase("full-range", true, "array", "fixed", "encode")
export const integersFullRangeFingerprintArrayFixedDecode = integerCase("full-range", true, "array", "fixed", "decode")
