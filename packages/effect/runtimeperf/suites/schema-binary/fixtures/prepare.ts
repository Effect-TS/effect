import * as Effect from "effect/Effect"
import * as Ndjson from "effect/encoding/Ndjson"
import * as SchemaBinary from "effect/encoding/SchemaBinary"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import assert from "node:assert/strict"
import protobuf from "protobufjs"
import type { ProtobufFixture } from "./data.ts"

interface Format {
  readonly name: string
  readonly encoded: Uint8Array
  readonly encode: () => unknown
  readonly decode: () => unknown
}

interface StreamFormat {
  readonly name: string
  readonly decode: () => ReadonlyArray<unknown>
  readonly expected: () => ReadonlyArray<unknown>
}

interface StreamSize {
  readonly name: string
  readonly frames: number
  readonly encoded: Uint8Array
}

const textEncoder = new TextEncoder()

const concatFrames = (frames: ReadonlyArray<Uint8Array>): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(frames.reduce((length, frame) => length + frame.length, 0))
  let offset = 0
  for (const frame of frames) {
    out.set(frame, offset)
    offset += frame.length
  }
  return out
}

export const prepare = <S extends Schema.ConstraintCodec<unknown, unknown>>(
  schema: S,
  value: S["Type"],
  protobufFixture: ProtobufFixture
): {
  readonly formats: ReadonlyArray<Format>
} => {
  const jsonSchema = Schema.toCodecJson(schema)
  const binaryCodec = SchemaBinary.toCodec(schema)
  const fingerprintCodec = SchemaBinary.toCodec(schema, { fingerprint: true })
  const jsonCodec = Schema.fromJsonString(jsonSchema)

  const binaryEncode = Schema.encodeUnknownSync(binaryCodec)
  const binaryDecode = Schema.decodeUnknownSync(binaryCodec)
  const fingerprintEncode = Schema.encodeUnknownSync(fingerprintCodec)
  const fingerprintDecode = Schema.decodeUnknownSync(fingerprintCodec)
  const jsonEncode = Schema.encodeUnknownSync(jsonCodec)
  const jsonDecode = Schema.decodeUnknownSync(jsonCodec)
  const protobufValue = protobufFixture.encodeInput(value)

  const binary = binaryEncode(value).slice()
  const fingerprint = fingerprintEncode(value).slice()
  const json = jsonEncode(value)
  const jsonBytes = textEncoder.encode(json)
  const protobufBytes = protobufFixture.type.encode(protobufValue).finish()
  const protobufDecode = () => protobufFixture.decodeOutput(protobufFixture.type.decode(protobufBytes))

  assert.deepStrictEqual(binaryDecode(binary), value)
  assert.deepStrictEqual(fingerprintDecode(fingerprint), value)
  assert.deepStrictEqual(jsonDecode(json), value)
  assert.deepStrictEqual(protobufDecode(), value)

  return {
    formats: [
      {
        name: "SchemaBinary",
        encoded: binary,
        encode: () => binaryEncode(value),
        decode: () => binaryDecode(binary)
      },
      {
        name: "SchemaBinary fingerprint",
        encoded: fingerprint,
        encode: () => fingerprintEncode(value),
        decode: () => fingerprintDecode(fingerprint)
      },
      {
        name: "JSON",
        encoded: jsonBytes,
        encode: () => jsonEncode(value),
        decode: () => jsonDecode(json)
      },
      {
        name: "Protobuf",
        encoded: protobufBytes,
        encode: () => protobufFixture.type.encode(protobufValue).finish(),
        decode: protobufDecode
      }
    ]
  }
}

export const prepareStream = <S extends Schema.ConstraintCodec<unknown, unknown>>(
  schema: S,
  values: ReadonlyArray<S["Type"]>,
  protobufFixture: ProtobufFixture
): { readonly formats: ReadonlyArray<StreamFormat>; readonly sizes: ReadonlyArray<StreamSize> } => {
  const binaryCodec = SchemaBinary.toCodec(schema)
  const binaryEncode = Schema.encodeUnknownSync(binaryCodec)
  const binaryFrames = values.map((value) => binaryEncode(value).slice())
  const binaryStream = concatFrames(binaryFrames)
  const binaryFragments = binaryFrames.map((frame) => {
    return [frame.subarray(0, 1), frame.subarray(1)] as const
  })

  const fingerprintEncode = Schema.encodeUnknownSync(SchemaBinary.toCodec(schema, { fingerprint: true }))
  const fingerprintFrames = values.map((value) => fingerprintEncode(value).slice())
  const fingerprintStream = concatFrames(fingerprintFrames)
  const fingerprintFragments = fingerprintFrames.map((frame) => {
    return [frame.subarray(0, 1), frame.subarray(1)] as const
  })

  const jsonSchema = Schema.toCodecJson(schema)
  const encodeJsonValue = Schema.encodeUnknownSync(jsonSchema)

  const protobufFrames = values.map((value) =>
    protobufFixture.type.encodeDelimited(protobufFixture.encodeInput(value)).finish()
  )
  const protobufStream = concatFrames(protobufFrames)
  const decodeProtobufStream = () => {
    const reader = protobuf.Reader.create(protobufStream)
    const decoded: Array<unknown> = []
    while (reader.pos < reader.len) {
      decoded.push(protobufFixture.decodeOutput(protobufFixture.type.decodeDelimited(reader)))
    }
    return decoded
  }

  const ndjsonFrames = values.map((value) => textEncoder.encode(`${JSON.stringify(encodeJsonValue(value))}\n`))
  const ndjsonStream = concatFrames(ndjsonFrames)
  const ndjsonFragments = ndjsonFrames.map((frame) => {
    return [frame.subarray(0, 1), frame.subarray(1)] as const
  })
  const ndjsonDecoder = Ndjson.decodeSchema(jsonSchema)()
  const runNdjson = (chunks: ReadonlyArray<Uint8Array>) =>
    Effect.runSync(
      Stream.fromIterable(chunks).pipe(
        Stream.pipeThroughChannel(ndjsonDecoder),
        Stream.runCollect,
        Effect.map((chunk) => Array.from(chunk))
      )
    )
  let ndjsonSingleIndex = 0
  let ndjsonFragmentedIndex = 0
  const decodeNdjsonSingle = () => runNdjson([ndjsonFrames[ndjsonSingleIndex++ % ndjsonFrames.length]!])
  const decodeNdjsonBatch = () => runNdjson([ndjsonStream])
  const decodeNdjsonFragmented = () => runNdjson(ndjsonFragments[ndjsonFragmentedIndex++ % ndjsonFragments.length]!)

  const feedShapes = (options?: { readonly fingerprint: true }) => {
    const frames = options === undefined ? binaryFrames : fingerprintFrames
    const fragments = options === undefined ? binaryFragments : fingerprintFragments
    const stream = options === undefined ? binaryStream : fingerprintStream
    const singleParser = SchemaBinary.parser(schema, options)
    const fragmentedParser = SchemaBinary.parser(schema, options)
    const batchParser = SchemaBinary.parser(schema, options)
    let singleIndex = 0
    let fragmentedIndex = 0
    return {
      single: () => singleParser.feedSync(frames[singleIndex++ % frames.length]),
      fragmented: () => {
        const pair = fragments[fragmentedIndex++ % fragments.length]
        const first = fragmentedParser.feedSync(pair[0])
        const second = fragmentedParser.feedSync(pair[1])
        return first.length === 0 ? second : [...first, ...second]
      },
      batch: () => batchParser.feedSync(stream),
      singleExpected: () => [values[(singleIndex - 1) % values.length]],
      fragmentedExpected: () => [values[(fragmentedIndex - 1) % values.length]]
    }
  }

  const defaultFeeds = feedShapes()
  const fingerprintFeeds = feedShapes({ fingerprint: true })
  const decodeSingle = defaultFeeds.single
  const decodeFragmented = defaultFeeds.fragmented
  const decodeBatch = defaultFeeds.batch
  assert.deepStrictEqual(decodeSingle(), [values[0]])
  assert.deepStrictEqual(decodeFragmented(), [values[0]])
  assert.deepStrictEqual(decodeBatch(), values)
  assert.deepStrictEqual(fingerprintFeeds.single(), [values[0]])
  assert.deepStrictEqual(fingerprintFeeds.fragmented(), [values[0]])
  assert.deepStrictEqual(fingerprintFeeds.batch(), values)
  assert.deepStrictEqual(decodeProtobufStream(), values)
  assert.deepStrictEqual(decodeNdjsonSingle(), [values[0]])
  assert.deepStrictEqual(decodeNdjsonFragmented(), [values[0]])
  assert.deepStrictEqual(decodeNdjsonBatch(), values)

  return {
    formats: [
      {
        name: "SchemaBinary parser / single frame",
        decode: decodeSingle,
        expected: defaultFeeds.singleExpected
      },
      { name: "SchemaBinary parser / batch", decode: decodeBatch, expected: () => values },
      {
        name: "SchemaBinary parser / fragmented",
        decode: decodeFragmented,
        expected: defaultFeeds.fragmentedExpected
      },
      {
        name: "SchemaBinary fingerprint / single frame",
        decode: fingerprintFeeds.single,
        expected: fingerprintFeeds.singleExpected
      },
      {
        name: "SchemaBinary fingerprint / batch",
        decode: fingerprintFeeds.batch,
        expected: () => values
      },
      {
        name: "SchemaBinary fingerprint / fragmented",
        decode: fingerprintFeeds.fragmented,
        expected: fingerprintFeeds.fragmentedExpected
      },
      {
        name: "Protobuf decodeDelimited / batch",
        decode: decodeProtobufStream,
        expected: () => values
      },
      {
        name: "NDJSON Channel / single frame",
        decode: decodeNdjsonSingle,
        expected: () => [values[(ndjsonSingleIndex - 1) % values.length]]
      },
      { name: "NDJSON Channel / batch", decode: decodeNdjsonBatch, expected: () => values },
      {
        name: "NDJSON Channel / fragmented",
        decode: decodeNdjsonFragmented,
        expected: () => [values[(ndjsonFragmentedIndex - 1) % values.length]]
      }
    ],
    sizes: [
      { name: "SchemaBinary", frames: values.length, encoded: binaryStream },
      { name: "SchemaBinary fingerprint", frames: values.length, encoded: fingerprintStream },
      { name: "Protobuf", frames: values.length, encoded: protobufStream },
      { name: "NDJSON", frames: values.length, encoded: ndjsonStream }
    ]
  }
}
