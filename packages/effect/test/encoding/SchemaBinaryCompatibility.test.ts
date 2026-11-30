import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema, Stream } from "effect"
import { SchemaBinary } from "effect/encoding"
import { readFileSync } from "node:fs"
import { wireCases } from "./fixtures/schemaBinaryCases.ts"

interface Frames {
  readonly frames: ReadonlyArray<string>
  readonly batch: string
}

const reference: {
  readonly referenceCommit: string
  readonly cases: Record<string, Record<"default" | "fingerprint", Frames & { readonly dictionary?: Frames }>>
} = JSON.parse(readFileSync(new URL("./fixtures/schemaBinaryReference.json", import.meta.url), "utf8"))

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"))

// Split headers and short payloads byte by byte, and larger payloads at uneven
// boundaries. Both the split positions and the expected bytes are deterministic.
function fragments(value: Uint8Array<ArrayBuffer>): Array<Uint8Array<ArrayBuffer>> {
  const out: Array<Uint8Array<ArrayBuffer>> = []
  for (let offset = 0; offset < value.length;) {
    const size = offset < 32 ? 1 : 97
    out.push(value.subarray(offset, offset + size))
    offset += size
  }
  return out
}

describe("SchemaBinary compatibility with main", () => {
  it("has a frozen reference for every case", () => {
    assert.strictEqual(reference.referenceCommit, "ddc5b589c6cb1e77b9e0ea6deaf8b9279b2d7050")
    assert.deepStrictEqual(Object.keys(reference.cases), wireCases.map(({ name }) => name))
    assert.strictEqual(new Set(wireCases.map(({ name }) => name)).size, wireCases.length)
  })

  for (const { dictionary, equals, name, schema, values } of wireCases) {
    const assertValue = (actual: unknown, expected: unknown, label?: string) => {
      if (equals) assert.isTrue(equals(actual, expected), label)
      else assert.deepStrictEqual(actual, expected, label)
    }
    const assertValues = (actual: ReadonlyArray<unknown>) => {
      assert.strictEqual(actual.length, values.length)
      actual.forEach((value, i) => assertValue(value, values[i], `value ${i}`))
    }
    for (const fingerprint of [false, true]) {
      const mode = fingerprint ? "fingerprint" : "default"
      const options = { fingerprint }
      const expected = reference.cases[name][mode]

      describe(`${name} / ${mode}`, () => {
        it("encodes the exact reference frames through every synchronous encoder", () => {
          const encode = Schema.encodeUnknownSync(SchemaBinary.toCodec(schema, options))
          const direct = SchemaBinary.encodeUnknownSync(schema, options)
          const connection = SchemaBinary.encoder(schema, options)
          const strict = fingerprint ? undefined : Schema.encodeUnknownSync(SchemaBinary.toCodecStrict(schema))
          assert.strictEqual(expected.frames.length, values.length)
          values.forEach((value, i) => {
            assert.strictEqual(hex(encode(value)), expected.frames[i], `codec, value ${i}`)
            assert.strictEqual(hex(direct(value)), expected.frames[i], `direct, value ${i}`)
            assert.strictEqual(hex(connection.encode(value)), expected.frames[i], `connection, value ${i}`)
            if (strict) assert.strictEqual(hex(strict(value)), expected.frames[i], `strict, value ${i}`)
          })
        })

        it("decodes the reference frames", () => {
          const decode = Schema.decodeUnknownSync(SchemaBinary.toCodec(schema, options))
          const strict = fingerprint ? undefined : Schema.decodeUnknownSync(SchemaBinary.toCodecStrict(schema))
          expected.frames.forEach((frame, i) => {
            assertValue(decode(bytes(frame)), values[i], `codec, value ${i}`)
            if (strict) assertValue(strict(bytes(frame)), values[i], `strict, value ${i}`)
          })
        })

        it("encodes the exact reference batch", () => {
          assert.strictEqual(hex(SchemaBinary.encodeManyUnknownSync(schema, options)(values)), expected.batch)
          assert.strictEqual(hex(SchemaBinary.encoder(schema, options).encodeMany(values)), expected.batch)
        })

        for (const useDictionary of dictionary ? [false, true] : [false]) {
          const streamOptions = { ...options, dictionary: useDictionary }
          const streamExpected = useDictionary ? expected.dictionary! : expected
          const label = useDictionary ? "with a connection dictionary" : "without a connection dictionary"

          if (useDictionary) {
            it(`encodes the exact reference frames and batch ${label}`, () => {
              assert.isDefined(expected.dictionary)
              const encoder = SchemaBinary.encoder(schema, streamOptions)
              assert.deepStrictEqual(values.map((value) => hex(encoder.encode(value))), streamExpected.frames)
              assert.strictEqual(
                hex(SchemaBinary.encoder(schema, streamOptions).encodeMany(values)),
                streamExpected.batch
              )
            })
          }

          it(`parses reference frames and fragmented batches ${label}`, () => {
            const parser = SchemaBinary.parser(schema, streamOptions)
            const decoded = streamExpected.frames.flatMap((frame) => parser.feedSync(bytes(frame)))
            parser.endSync()
            assertValues(decoded)

            const fragmented = SchemaBinary.parser(schema, streamOptions)
            const batch = fragments(bytes(streamExpected.batch)).flatMap((chunk) => fragmented.feedSync(chunk))
            fragmented.endSync()
            assertValues(batch)
          })

          // Channels expose ordinary framing; connection dictionaries belong to
          // encoder/parser and are covered above.
          if (!useDictionary) {
            it.effect(`streams the reference bytes in both directions ${label}`, () =>
              Effect.gen(function*() {
                const encoded = yield* Stream.fromArray(values).pipe(
                  Stream.pipeThroughChannel(SchemaBinary.encode(schema, streamOptions)()),
                  // Copy pooled output before the next encoder call can reuse it.
                  Stream.map(hex),
                  Stream.runCollect
                )
                assert.strictEqual(encoded.join(""), streamExpected.batch)

                const decoded = yield* Stream.fromArray(fragments(bytes(streamExpected.batch))).pipe(
                  Stream.pipeThroughChannel(SchemaBinary.decode(schema, streamOptions)()),
                  Stream.runCollect
                )
                assertValues(decoded)
              }))
          }
        }
      })
    }
  }
})
