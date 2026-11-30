/** @effect-diagnostics schemaStructWithTag:off */
/** @effect-diagnostics schemaNumber:off */
/** @effect-diagnostics preferTypedSchemaDecoder:off */
import { assert, describe, it } from "@effect/vitest"
import {
  Array as Arr,
  BigDecimal,
  Cause,
  Channel,
  Chunk,
  DateTime,
  Duration,
  Effect,
  Exit,
  HashMap,
  HashSet,
  Option,
  Redacted,
  Result,
  Schema,
  SchemaAST,
  SchemaGetter,
  SchemaIssue,
  SchemaParser,
  SchemaTransformation,
  Stream
} from "effect"
import * as SchemaBinary from "effect/encoding/SchemaBinary"
import * as CompilerRegistry from "effect/internal/schema/compilerRegistry"
import * as Interpreter from "effect/internal/schema/interpreter"
import * as InternalParser from "effect/internal/schema/parser"
import * as SchemaJITCompiler from "effect/schema/SchemaJITCompiler"

const encode = <A, I>(schema: Schema.Codec<A, I>, value: A): Uint8Array<ArrayBuffer> =>
  Schema.encodeUnknownSync(SchemaBinary.toCodec(schema))(value)

const roundtrip = <A, I>(schema: Schema.Codec<A, I>, value: A): A => {
  const codec = SchemaBinary.toCodec(schema)
  return Schema.decodeUnknownSync(codec)(Schema.encodeUnknownSync(codec)(value))
}

const concat = (...chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

const uvarint = (value: number): Array<number> => {
  const out: Array<number> = []
  while (value > 0x7F) {
    out.push((value & 0x7F) | 0x80)
    value = Math.floor(value / 128)
  }
  out.push(value)
  return out
}

const nestedArrayFrame = (depth: number): Uint8Array<ArrayBuffer> => {
  const lengths = [1]
  for (let i = 0; i < depth; i++) {
    const childLength = lengths[i]
    lengths.push(1 + uvarint(childLength).length + childLength)
  }
  const bodyLength = lengths[depth]
  const header = uvarint(bodyLength + 1)
  const out = new Uint8Array(header.length + 1 + bodyLength)
  out.set(header)
  let offset = header.length
  out[offset++] = 0x20
  for (let i = depth; i > 0; i--) {
    out[offset++] = 1
    const childHeader = uvarint(lengths[i - 1])
    out.set(childHeader, offset)
    offset += childHeader.length
  }
  out[offset] = 0
  return out
}

const int64Frame = (value: bigint): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(10)
  out[0] = 9
  out[1] = 0x20
  new DataView(out.buffer).setBigInt64(2, value, true)
  return out
}

const sameNumber = (actual: unknown, expected: number) => {
  assert.isTrue(
    Object.is(actual, expected),
    `expected ${globalThis.String(actual)} to be exactly ${globalThis.String(expected)}`
  )
}

const encodeFingerprint = <A, I>(schema: Schema.Codec<A, I>, value: A): Uint8Array<ArrayBuffer> =>
  Schema.encodeUnknownSync(SchemaBinary.toCodec(schema, { fingerprint: true }))(value)

const roundtripFingerprint = <A, I>(schema: Schema.Codec<A, I>, value: A): A => {
  const codec = SchemaBinary.toCodec(schema, { fingerprint: true })
  return Schema.decodeUnknownSync(codec)(Schema.encodeUnknownSync(codec)(value))
}

// Splits a fingerprint frame into its layout hash and the payload after it,
// both as comparable strings.
const fingerprintFrame = <A, I>(
  schema: Schema.Codec<A, I>,
  value: A
): { readonly fingerprint: string; readonly payload: string } => {
  const bytes = encodeFingerprint(schema, value)
  let offset = 0
  while ((bytes[offset] & 0x80) !== 0) offset++
  offset++
  assert.strictEqual(bytes[offset], 0x21)
  return {
    fingerprint: Array.from(bytes.subarray(offset + 1, offset + 9)).join(","),
    payload: Array.from(bytes.subarray(offset + 9)).join(",")
  }
}

const fingerprintOf = <A, I>(schema: Schema.Codec<A, I>, value: A): string =>
  fingerprintFrame(schema, value).fingerprint

const schemaError = (f: () => unknown): Schema.SchemaError => {
  try {
    f()
  } catch (error) {
    if (Schema.isSchemaError(error)) return error
    throw error
  }
  throw new Error("expected SchemaError")
}

describe("SchemaBinary", () => {
  // Rows whose present optional fields differ, shared by the row-run shape
  // tests in both wire modes.
  const Varying = Schema.Struct({
    id: Schema.String,
    a: Schema.optionalKey(Schema.String),
    b: Schema.optionalKey(Schema.Number)
  })
  const varying = [
    { id: "0", a: "x" },
    { id: "1" },
    { id: "2", a: "x", b: 1 },
    { id: "3", a: "x" },
    { id: "4", b: 2 }
  ]

  describe("wire layout", () => {
    it("packs fixed-size array elements", () => {
      const numbers = [1.5, Number.NaN, -0, Number.POSITIVE_INFINITY]
      const numberBytes = encode(Schema.Array(Schema.Number), numbers)
      const decoded = roundtrip(Schema.Array(Schema.Number), numbers)
      // length, envelope, count, mode byte, four f64 elements
      assert.strictEqual(numberBytes.length, 36)
      assert.strictEqual(decoded[0], 1.5)
      assert.isTrue(Number.isNaN(decoded[1]))
      assert.isTrue(Object.is(decoded[2], -0))
      assert.strictEqual(decoded[3], Number.POSITIVE_INFINITY)

      const boolBytes = encode(Schema.Array(Schema.Boolean), [true, false, true])
      assert.strictEqual(boolBytes.length, 6)
      assert.deepStrictEqual(roundtrip(Schema.Array(Schema.Boolean), [true, false, true]), [true, false, true])
    })

    it("length-prefixes variable-size array elements and nested arrays", () => {
      assert.deepStrictEqual(
        roundtrip(Schema.Array(Schema.String), ["ab", "", "cdé"]),
        ["ab", "", "cdé"]
      )
      assert.deepStrictEqual(
        roundtrip(Schema.Array(Schema.Array(Schema.Number)), [[1, 2], [], [3]]),
        [[1, 2], [], [3]]
      )
    })

    it("round-trips zero-width array elements", () => {
      assert.deepStrictEqual(roundtrip(Schema.Array(Schema.Null), [null, null, null]), [null, null, null])
      assert.deepStrictEqual(
        roundtrip(Schema.Array(Schema.Undefined), [undefined, undefined]),
        [undefined, undefined]
      )
    })

    it("distinguishes absent optionals from present zero-width values", () => {
      const schema = Schema.Struct({ value: Schema.optionalKey(Schema.Undefined) })
      const absent = roundtrip(schema, {})
      const present = roundtrip(schema, { value: undefined })

      assert.isFalse(Object.hasOwn(absent, "value"))
      assert.isTrue(Object.hasOwn(present, "value"))
      assert.strictEqual(present.value, undefined)
      assert.strictEqual(roundtrip(Schema.Null, null), null)
      assert.strictEqual(roundtrip(Schema.Void, undefined), undefined)
    })

    it("includes non-enumerable fields in row presence masks", () => {
      const Row = Schema.Struct({ id: Schema.String, value: Schema.optionalKey(Schema.Undefined) })
      const row = Object.defineProperty({ id: "1" }, "value", { value: undefined })
      for (const decoded of [roundtrip(Schema.Array(Row), [row]), roundtripFingerprint(Schema.Array(Row), [row])]) {
        assert.isTrue(Object.hasOwn(decoded[0], "value"))
      }
    })

    it("round-trips every literal leaf kind and registered symbols", () => {
      const literals = Schema.Union([
        Schema.Literal("text"),
        Schema.Literal(1),
        Schema.Literal(true),
        Schema.Literal(2n)
      ])
      for (const value of ["text", 1, true, 2n] as const) {
        assert.strictEqual(roundtrip(literals, value), value)
      }

      const registered = Symbol.for("SchemaBinary/registered")
      assert.strictEqual(roundtrip(Schema.Symbol, registered), registered)
      assert.strictEqual(roundtrip(Schema.UniqueSymbol(registered), registered), registered)
    })

    it("omits the count for fixed tuples and includes it for optional tuples", () => {
      const pair = Schema.Tuple([Schema.String, Schema.Number])
      // length, envelope, then a length-prefixed slot each: "key" and varint 42
      assert.strictEqual(encode(pair, ["key", 42]).length, 8)
      assert.deepStrictEqual(roundtrip(pair, ["key", 42]), ["key", 42])

      const optional = Schema.Tuple([Schema.Number, Schema.optionalKey(Schema.Number)])
      assert.deepStrictEqual(roundtrip(optional, [1]), [1])
      assert.deepStrictEqual(roundtrip(optional, [1, 2]), [1, 2])
    })

    it("supports tuple rest and trailing slots", () => {
      const schema = Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Number, Schema.Boolean])
      assert.deepStrictEqual(
        roundtrip(schema, ["head", 1.5, 2.5, 3.5, true]),
        ["head", 1.5, 2.5, 3.5, true]
      )
      assert.deepStrictEqual(roundtrip(schema, ["head", false]), ["head", false])
    })

    it("writes a length-first frame and rejects envelope or leftovers", () => {
      const codec = SchemaBinary.toCodec(Schema.Number)
      const bytes = Schema.encodeUnknownSync(codec)(1)
      assert.deepStrictEqual(Array.from(bytes), [2, 0x20, 0x02])

      const flags = bytes.slice()
      flags[1] = 0x21
      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(flags)).message, /version 2 envelope, flags 0/)

      const version = bytes.slice()
      version[1] = 0x30
      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(version)).message, /version 2 envelope, flags 0/)
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(codec)(concat(bytes, bytes))).message,
        /no leftover bytes/
      )
    })
  })

  describe("string content", () => {
    it("preserves a leading U+FEFF in strings", () => {
      assert.strictEqual(roundtrip(Schema.String, "\uFEFFreport"), "\uFEFFreport")
    })
  })

  describe("output arena", () => {
    it("keeps an earlier result stable through later encodes and arena rollover", () => {
      const codec = SchemaBinary.toCodec(Schema.String)
      const encode = Schema.encodeUnknownSync(codec)
      const first = encode("first")
      const expected = first.slice()
      let rolledOver = false

      for (let i = 0; i < 500; i++) {
        const later = encode(`later-${i}-${"x".repeat(512)}`)
        if (later.buffer !== first.buffer) rolledOver = true
        assert.deepStrictEqual(first, expected)
      }

      assert.isTrue(rolledOver)
      assert.strictEqual(Schema.decodeUnknownSync(codec)(first), "first")
    })

    it("keeps different results independent inside a shared arena", () => {
      const codec = SchemaBinary.toCodec(Schema.String)
      const encode = Schema.encodeUnknownSync(codec)
      const decode = Schema.decodeUnknownSync(codec)
      const results = [encode("alpha"), encode("bravo"), encode("charlie")]

      assert.deepStrictEqual(results.map((bytes) => decode(bytes)), ["alpha", "bravo", "charlie"])
      const shared = results.flatMap((left, index) => results.slice(index + 1).map((right) => [left, right] as const))
        .find(([left, right]) => left.buffer === right.buffer)
      assert.isDefined(shared)
      assert.notStrictEqual(shared![0].byteOffset, shared![1].byteOffset)
    })

    it("preserves nested two-phase codec composition", () => {
      const Inner = Schema.Struct({ id: Schema.Number, label: Schema.String })
      const Outer = Schema.Struct({ id: Schema.String, inner: SchemaBinary.toCodec(Inner) })
      const codec = SchemaBinary.toCodec(Outer)
      const value = { id: "outer", inner: { id: 1, label: "inner" } }

      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(Schema.encodeUnknownSync(codec)(value)), value)
    })

    it.effect("keeps concurrent fiber results readable after their producing turn", () => {
      const Value = Schema.Struct({ id: Schema.Number, value: Schema.String })
      const codec = SchemaBinary.toCodec(Value)
      const encode = Schema.encodeUnknownEffect(codec)
      const decode = Schema.decodeUnknownSync(codec)
      const values = Array.from({ length: 100 }, (_, id) => ({ id, value: `value-${id}` }))

      return Effect.gen(function*() {
        const encoded = yield* Effect.forEach(
          values,
          (value) => encode(value).pipe(Effect.flatMap((bytes) => Effect.yieldNow.pipe(Effect.as(bytes)))),
          { concurrency: "unbounded" }
        )
        yield* Effect.yieldNow
        assert.deepStrictEqual(encoded.map((bytes) => decode(bytes)), values)
      })
    })
  })

  describe("large byte payloads", () => {
    const payload = (length: number, seed = 1) => new Uint8Array(length).map((_, i) => (i * 31 + seed) & 0xFF)
    const sized = (...chunks: ReadonlyArray<Uint8Array>) => {
      const body = concat(...chunks)
      return concat(Uint8Array.from(uvarint(body.length)), body)
    }
    const field = (tag: number, ...chunks: ReadonlyArray<Uint8Array>) => concat(Uint8Array.of(tag), sized(...chunks))
    const Envelope = Schema.Struct({
      head: Schema.Uint8Array.pipe(SchemaBinary.fieldId(1)),
      body: Schema.Struct({
        data: Schema.Uint8Array.pipe(SchemaBinary.fieldId(1)),
        name: Schema.String.pipe(SchemaBinary.fieldId(2))
      }).pipe(SchemaBinary.fieldId(2))
    })
    // The name outgrows the output buffer by itself.
    const envelope = { head: payload(20_000), body: { data: payload(300_000, 7), name: "n".repeat(70_000) } }
    const Message = Schema.Struct({
      data: Schema.Uint8Array.pipe(SchemaBinary.fieldId(1)),
      n: Schema.Number.pipe(SchemaBinary.fieldId(2))
    })

    it("writes large nested payloads with minimal length prefixes", () => {
      assert.deepStrictEqual(
        encode(Envelope, envelope),
        sized(
          Uint8Array.of(0x20),
          field(8, envelope.head),
          field(16, field(8, envelope.body.data), field(16, new TextEncoder().encode(envelope.body.name)))
        )
      )
    })

    it("batches row runs that end in large payloads", () => {
      const Rows = Schema.Array(Schema.Struct({ id: Schema.Number, data: Schema.Uint8Array }))
      const values = [
        [{ id: 1, data: payload(10) }, { id: 2, data: payload(300_000) }],
        [{ id: 3, data: payload(40_000, 3) }, { id: 4, data: payload(10, 5) }]
      ]
      const parser = SchemaBinary.parser(Rows)
      assert.deepStrictEqual(parser.feedSync(SchemaBinary.encodeManyUnknownSync(Rows)(values)), values)
      parser.endSync()
    })

    it("leaves later and earlier frames intact after a failure behind a large payload", () => {
      const encodeEnvelope = Schema.encodeUnknownSync(SchemaBinary.toCodec(Envelope))
      const earlier = encode(Schema.String, "earlier")
      const earlierBytes = earlier.slice()
      const expected = encodeEnvelope(envelope).slice()
      assert.throws(() => encodeEnvelope({ ...envelope, body: { ...envelope.body, name: 1 } }))
      assert.deepStrictEqual(encodeEnvelope(envelope), expected)
      assert.deepStrictEqual(earlier, earlierBytes)
    })

    it("reads large payloads when the encode call returns", () => {
      const data = new Uint8Array(20_000).fill(3)
      // The getter runs after `data` has been visited.
      const mutating = (payload: Uint8Array, value: number) => ({
        data: payload,
        get n() {
          data[0] = value
          return 1
        }
      })
      const codec = SchemaBinary.toCodec(Message)
      const bytes = Schema.encodeUnknownSync(codec)(mutating(data, 9))
      assert.strictEqual(Schema.decodeUnknownSync(codec)(bytes).data[0], 9)

      // A later frame of the same call still reaches an earlier frame's payload.
      const batch = SchemaBinary.encoder(Message).encodeMany([{ data, n: 1 }, mutating(new Uint8Array(4), 5)])
      assert.strictEqual(SchemaBinary.parser(Message).feedSync(batch)[0].data[0], 5)
    })

    it("fails with a schema error when a large payload's buffer shrinks or detaches during writing", () => {
      const key = "__binary_payload_mutation__"
      const schema = Schema.Struct({
        data: Schema.Uint8Array.pipe(SchemaBinary.fieldId(1)),
        [key]: Schema.Number.pipe(SchemaBinary.fieldId(2))
      })
      const encodeMessage = SchemaBinary.encoder(schema).encode
      const encodeChanging = (change: (buffer: ArrayBuffer) => void) => {
        const buffer = new ArrayBuffer(20_000, { maxByteLength: 20_000 })
        // Install a getter on the parsed output, so the change occurs after
        // the writer has recorded the payload's original length.
        // oxlint-disable-next-line no-extend-native -- temporary observer, restored below
        Object.defineProperty(Object.prototype, key, {
          configurable: true,
          set(value: number) {
            Object.defineProperty(this, key, {
              configurable: true,
              enumerable: true,
              get() {
                change(buffer)
                return value
              }
            })
          }
        })
        try {
          return encodeMessage({ data: new Uint8Array(buffer), [key]: 1 })
        } finally {
          Reflect.deleteProperty(Object.prototype, key)
        }
      }
      schemaError(() => encodeChanging((buffer) => buffer.resize(17_000)))
      schemaError(() => encodeChanging((buffer) => structuredClone(buffer, { transfer: [buffer] })))
    })
  })

  describe("numbers", () => {
    it("encodes integral values as sign-magnitude varints", () => {
      assert.deepStrictEqual(Array.from(encode(Schema.Number, 0)), [2, 0x20, 0])
      assert.deepStrictEqual(Array.from(encode(Schema.Number, -0)), [2, 0x20, 1])
      assert.deepStrictEqual(Array.from(encode(Schema.Number, 1)), [2, 0x20, 2])
      assert.deepStrictEqual(Array.from(encode(Schema.Number, -1)), [2, 0x20, 3])
      for (const value of [0, -0, 1, -1, 42, -42, 127, -128]) {
        sameNumber(roundtrip(Schema.Number, value), value)
      }
    })

    it("covers every varint width up to the seven byte cap, both signs", () => {
      for (let width = 1; width <= 7; width++) {
        // the widest magnitude this many varint bytes can hold, and the first
        // magnitude that needs one more
        const last = 2 ** (7 * width - 1) - 1
        const next = 2 ** (7 * width - 1)
        for (const sign of [1, -1]) {
          const inside = sign * last
          const outside = sign * next
          assert.strictEqual(encode(Schema.Number, inside).length, 2 + width, `${inside}`)
          sameNumber(roundtrip(Schema.Number, inside), inside)
          // past the cap the value takes the f64 form instead of an eighth byte
          assert.strictEqual(encode(Schema.Number, outside).length, width === 7 ? 10 : 3 + width, `${outside}`)
          sameNumber(roundtrip(Schema.Number, outside), outside)
        }
      }
    })

    it("encodes short decimals as a mantissa varint plus one scale byte", () => {
      assert.deepStrictEqual(Array.from(encode(Schema.Number, 1.5)), [3, 0x20, 30, 1])
      assert.deepStrictEqual(Array.from(encode(Schema.Number, -0.5)), [3, 0x20, 11, 1])
      assert.deepStrictEqual(Array.from(encode(Schema.Number, 0.001)), [3, 0x20, 2, 3])
      assert.deepStrictEqual(Array.from(encode(Schema.Number, 12.5)), [4, 0x20, 0xFA, 0x01, 1])
      for (const value of [0.1, 1.3, 4.7, 98.5, -123.456, 12345678.5, 0.00000001]) {
        sameNumber(roundtrip(Schema.Number, value), value)
      }
      // the widest mantissa a decimal may carry, and the first one past it
      const inside = 219902325555.1 // (2 ** 41 - 1) / 10
      assert.strictEqual(encode(Schema.Number, inside).length, 9)
      sameNumber(roundtrip(Schema.Number, inside), inside)
      const outside = 219902325555.3
      assert.strictEqual(encode(Schema.Number, outside).length, 10)
      sameNumber(roundtrip(Schema.Number, outside), outside)
    })

    it("keeps f64 for values neither a capped varint nor a decimal can hold", () => {
      const values = [
        Number.EPSILON,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        Number.MAX_SAFE_INTEGER,
        Number.MIN_SAFE_INTEGER,
        Number.MAX_VALUE,
        Math.PI,
        1e-9,
        2 ** 48,
        -(2 ** 48)
      ]
      for (const value of values) {
        assert.strictEqual(encode(Schema.Number, value).length, 10, `${value}`)
        sameNumber(roundtrip(Schema.Number, value), value)
      }
    })

    it("discriminates struct number forms with the field wire kind", () => {
      const schema = Schema.Struct({ n: Schema.Number })
      // length, envelope, five-byte field tag, payload
      assert.strictEqual(encode(schema, { n: 7 }).length, 8)
      assert.strictEqual(encode(schema, { n: 7.5 }).length, 10)
      assert.strictEqual(encode(schema, { n: Math.PI }).length, 15)
      assert.deepStrictEqual(roundtrip(schema, { n: 7 }), { n: 7 })
      assert.deepStrictEqual(roundtrip(schema, { n: 7.5 }), { n: 7.5 })
      assert.deepStrictEqual(roundtrip(schema, { n: Math.PI }), { n: Math.PI })
      sameNumber(roundtrip(schema, { n: -0 }).n, -0)
    })

    it("uses the decimal wire kind in struct fields and record pairs", () => {
      const Field = Schema.Struct({ n: Schema.Number.pipe(SchemaBinary.fieldId(1)) })
      assert.deepStrictEqual([...encode(Field, { n: 7.5 })], [5, 0x20, 13, 0x96, 1, 1])

      const Record = Schema.Record(Schema.String, Schema.Number)
      assert.deepStrictEqual([...encode(Record, { x: 7.5 })], [8, 0x20, 0, 5, 13, 120, 0x96, 1, 1])
      assert.deepStrictEqual(roundtrip(Record, { x: 7.5 }), { x: 7.5 })
    })

    it("packs a uniform number array behind one mode byte", () => {
      const integers = [0, -0, 1, -1, 1000, -1000]
      // length, envelope, count, mode, four one-byte and two two-byte varints
      assert.strictEqual(encode(Schema.Array(Schema.Number), integers).length, 12)
      const decoded = roundtrip(Schema.Array(Schema.Number), integers)
      integers.forEach((value, index) => sameNumber(decoded[index], value))

      // one short decimal moves the run to the packed decimal mode
      const mixed = [1, 2.5]
      // length, envelope, count, mode, a one-byte and a two-byte code
      assert.strictEqual(encode(Schema.Array(Schema.Number), mixed).length, 7)
      assert.deepStrictEqual(roundtrip(Schema.Array(Schema.Number), mixed), mixed)
      const decimals = [-0, 0.25, 1e6, -12.75]
      const decoded2 = roundtrip(Schema.Array(Schema.Number), decimals)
      decimals.forEach((value, index) => sameNumber(decoded2[index], value))

      // one value outside both varint and decimal moves the whole run to f64
      const wide = [1, Math.PI]
      assert.strictEqual(encode(Schema.Array(Schema.Number), wide).length, 20)
      assert.deepStrictEqual(roundtrip(Schema.Array(Schema.Number), wide), wide)
      assert.deepStrictEqual(roundtrip(Schema.Array(Schema.Number), []), [])
      assert.deepStrictEqual(
        roundtrip(Schema.Array(Schema.Array(Schema.Number)), [[1, 2], [], [3.5]]),
        [[1, 2], [], [3.5]]
      )
    })

    it("preserves packed f64 bytes and retained frames when an array exceeds the output arena", () => {
      const schema = Schema.Array(Schema.Number)
      const values = Array.from({ length: 10_000 }, (_, i) => i % 2 ? -0 : Math.PI)
      const payload = new Uint8Array(values.length * 8)
      const view = new DataView(payload.buffer)
      values.forEach((value, index) => view.setFloat64(index * 8, value, true))
      const count = uvarint(values.length)
      const expected = concat(
        Uint8Array.from([...uvarint(2 + count.length + payload.length), 0x20, ...count, 0]),
        payload
      )
      const codec = SchemaBinary.toCodec(schema)
      const retained: Array<Uint8Array> = []
      for (const encode of [Schema.encodeUnknownSync(codec), SchemaBinary.encodeUnknownSync(schema)]) {
        for (let i = 0; i < 3; i++) retained.push(encode(values))
      }
      SchemaBinary.encodeUnknownSync(schema)(values.map((value) => value + 1))
      for (const bytes of retained) {
        assert.deepStrictEqual(bytes, expected)
        assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), values)
        assert.deepStrictEqual(SchemaBinary.parser(schema).feedSync(bytes), [values])
      }
    })

    it("rejects packed f64 payloads whose size differs from the element count", () => {
      const schema = Schema.Array(Schema.Number)
      const codec = SchemaBinary.toCodec(schema)
      const valid = Schema.encodeUnknownSync(codec)([Math.PI, -0]).slice()
      for (const delta of [-1, 1]) {
        const invalid = new Uint8Array(valid.length + delta)
        invalid.set(valid.subarray(0, invalid.length))
        invalid[0] += delta
        assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(invalid)).message, /Expected f64/)
        assert.match(schemaError(() => SchemaBinary.parser(schema).feedSync(invalid)).message, /Expected f64/)
      }
    })

    it("rejects non-number elements in uniform number arrays", () => {
      const schema = Schema.Array(Schema.Number)
      const encoders = [Schema.encodeUnknownSync(SchemaBinary.toCodec(schema)), SchemaBinary.encodeUnknownSync(schema)]
      for (const value of ["x", undefined, null, 1n]) {
        // a leading Math.PI settles the run on f64 before value is reached
        for (const first of [1, Math.PI]) {
          for (const encode of encoders) {
            const error = schemaError(() => encode([first, 2, 3, value]))
            assert.match(error.message, /Expected (a )?number/)
            assert.include(error.message, "at [3]")
          }
        }
      }
    })

    it("validates every array element and reads getters once before writing f64 values", () => {
      const values = [Math.PI, 1, 2, 3]
      let reads = 0
      const input: Array<number> = []
      for (const [index, value] of values.entries()) {
        Object.defineProperty(input, index, {
          enumerable: true,
          get: () => {
            reads++
            return value
          }
        })
      }
      const codec = SchemaBinary.toCodec(Schema.Array(Schema.Number))
      const bytes = Schema.encodeUnknownSync(codec)(input)
      assert.strictEqual(reads, values.length)
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), values)
    })

    it("transforms array elements before classifying their numeric wire representation", () => {
      const codec = SchemaBinary.toCodec(Schema.Array(Schema.flip(Schema.NumberFromString)))
      const values = [String(Math.PI), "2", "3"]
      const bytes = Schema.encodeUnknownSync(codec)(values)
      assert.deepStrictEqual(bytes, encode(Schema.Array(Schema.Number), values.map(Number)))
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), values)
    })

    it("validates the full numeric array in a wire-selected union member", () => {
      const schema = Schema.Union([
        Schema.Struct({ tag: Schema.Literal("x"), values: Schema.Array(Schema.Number) }),
        Schema.Struct({ tag: Schema.Literal("x"), version: Schema.Literal("v"), values: Schema.Array(Schema.Unknown) })
      ])
      const value = { tag: "x", version: "v", values: [Math.PI, 2, 3, "wrong for the first wire variant"] }
      assert.isTrue(Schema.is(schema)(value))
      for (const fingerprint of [false, true]) {
        const codec = SchemaBinary.toCodec(schema, { fingerprint })
        assert.throws(() => Schema.encodeUnknownSync(codec)(value), Schema.SchemaError, /number/)
      }
    })

    it("rejects holes left by optional numeric element encodings", () => {
      const element = Schema.optionalKey(Schema.Number).pipe(Schema.decode({
        decode: SchemaGetter.passthrough(),
        encode: SchemaGetter.transformOptional((value) => Option.filter(value, (n) => n !== 2))
      }))
      const schema = Schema.Array(element)
      const value = [Math.PI, 1, 2, 3]
      const parsed = Schema.encodeUnknownSync(schema)(value)
      assert.strictEqual(parsed.length, 4)
      assert.isFalse(Object.hasOwn(parsed, 2))
      for (const fingerprint of [false, true]) {
        const options = { fingerprint }
        const codec = SchemaBinary.toCodec(schema, options)
        for (
          const encode of [
            Schema.encodeUnknownSync(codec),
            SchemaBinary.encodeUnknownSync(schema, options),
            SchemaBinary.encoder(schema, options).encode,
            (value: unknown) => SchemaBinary.encodeManyUnknownSync(schema, options)([value])
          ]
        ) {
          const error = schemaError(() => encode(value))
          assert.include(error.message, "number")
          assert.include(error.message, "[2]")
        }
      }
    })

    it("length-prefixes each number slot of a tuple", () => {
      const pair = Schema.Tuple([Schema.Number, Schema.Number])
      assert.strictEqual(encode(pair, [1, 2]).length, 6)
      assert.strictEqual(encode(pair, [1, 2.5]).length, 7)
      assert.strictEqual(encode(pair, [1, Math.PI]).length, 13)
      assert.deepStrictEqual(roundtrip(pair, [1, 2.5]), [1, 2.5])
      assert.deepStrictEqual(roundtrip(pair, [1, Math.PI]), [1, Math.PI])
      const rest = Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Number])
      assert.deepStrictEqual(roundtrip(rest, ["head", 1, 2.5, 3]), ["head", 1, 2.5, 3])
    })

    it("carries every form behind the union kind byte", () => {
      const schema = Schema.Union([Schema.Number, Schema.String])
      assert.strictEqual(encode(schema, 5).length, 4)
      assert.strictEqual(encode(schema, 5.5).length, 5)
      assert.strictEqual(encode(schema, Math.PI).length, 11)
      assert.strictEqual(roundtrip(schema, 5), 5)
      assert.strictEqual(roundtrip(schema, 5.5), 5.5)
      assert.strictEqual(roundtrip(schema, Math.PI), Math.PI)
      assert.strictEqual(roundtrip(schema, "x"), "x")
      sameNumber(roundtrip(schema, -0), -0)

      const tagged = Schema.Union([
        Schema.Struct({ _tag: Schema.Literal("A"), n: Schema.Number }),
        Schema.Struct({ _tag: Schema.Literal("B"), n: Schema.Int })
      ])
      assert.deepStrictEqual(roundtrip(tagged, { _tag: "A", n: 1.5 }), { _tag: "A", n: 1.5 })
      assert.deepStrictEqual(roundtrip(tagged, { _tag: "B", n: -7 }), { _tag: "B", n: -7 })
    })

    it("parses a stream whose numbers change width", () => {
      const values = [0, -0, 1, -1, 63, 64, 1_000_000, -1_000_000, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER]
      const bytes = concat(...values.map((value) => encode(Schema.Number, value)))
      const parser = SchemaBinary.parser(Schema.Number)
      const out: Array<number> = []
      for (const byte of bytes) out.push(...parser.feedSync(Uint8Array.of(byte)))
      parser.endSync()
      assert.strictEqual(out.length, values.length)
      values.forEach((value, index) => sameNumber(out[index], value))
    })

    it("emits a bare varint when the schema proves the value is an integer", () => {
      assert.deepStrictEqual(Array.from(encode(Schema.Int, 1)), [2, 0x20, 2])
      assert.deepStrictEqual(Array.from(encode(Schema.Natural, 1)), [2, 0x20, 2])
      assert.deepStrictEqual(Array.from(encode(Schema.Number.check(Schema.isInt32()), 1)), [2, 0x20, 2])

      // no mode byte for an array, no length prefix for a tuple slot
      assert.strictEqual(encode(Schema.Array(Schema.Int), [1, 2, 3]).length, 6)
      assert.strictEqual(encode(Schema.Array(Schema.Number), [1, 2, 3]).length, 7)
      assert.strictEqual(encode(Schema.Tuple([Schema.Int, Schema.Int]), [1, 2]).length, 4)
      assert.strictEqual(encode(Schema.Tuple([Schema.Number, Schema.Number]), [1, 2]).length, 6)

      for (const value of [0, -0, 1, -1, 2 ** 48, -(2 ** 48), Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) {
        sameNumber(roundtrip(Schema.Int, value), value)
        sameNumber(roundtrip(Schema.Array(Schema.Int), [value])[0], value)
        sameNumber(roundtrip(Schema.Struct({ n: Schema.Int }), { n: value }).n, value)
      }
      assert.deepStrictEqual(
        roundtrip(Schema.Array(Schema.Int), [1, -2, 3]),
        [1, -2, 3]
      )
    })

    it("rejects a non-integer that reaches the integer layout", () => {
      const codec = SchemaBinary.toCodec(Schema.Int)
      assert.match(
        schemaError(() => Schema.encodeUnknownSync(codec, { disableChecks: true })(1.5)).message,
        /an integer/
      )
    })

    it("rejects integer varints outside the safe-number range", () => {
      const codec = SchemaBinary.toCodec(Schema.Int)
      // Sign-magnitude encoding of Number.MAX_SAFE_INTEGER + 2. Converting it
      // to number would silently round it down to MAX_SAFE_INTEGER + 1.
      const unsafe = Uint8Array.of(9, 0x20, 0x82, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x20)

      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(unsafe)).message, /integer/)
    })

    it("rejects malformed number payloads", () => {
      const codec = SchemaBinary.toCodec(Schema.Number)
      // nine payload bytes are neither the varint nor the f64 form
      const wide = new Uint8Array([10, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0])
      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(wide)).message, /Expected f64/)
      // a varint that never terminates inside its extent
      const truncated = new Uint8Array([3, 0x20, 0x80, 0x80])
      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(truncated)).message, /complete value/)
      // a decimal tail whose scale byte is zero or out of range
      const zeroScale = new Uint8Array([3, 0x20, 30, 0])
      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(zeroScale)).message, /Expected decimal/)
      const wideScale = new Uint8Array([3, 0x20, 30, 9])
      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(wideScale)).message, /Expected decimal/)
      const longTail = new Uint8Array([4, 0x20, 30, 1, 1])
      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(longTail)).message, /Expected decimal/)

      const arrayCodec = SchemaBinary.toCodec(Schema.Array(Schema.Number))
      const run = Schema.encodeUnknownSync(arrayCodec)([1, 2, 3])
      const unknownMode = run.slice()
      unknownMode[3] = 3
      assert.match(schemaError(() => Schema.decodeUnknownSync(arrayCodec)(unknownMode)).message, /Expected f64/)
      const shortRun = run.slice(0, run.length - 1)
      shortRun[0] -= 1
      assert.match(schemaError(() => Schema.decodeUnknownSync(arrayCodec)(shortRun)).message, /complete value/)
    })
  })

  describe("fixed-width integers", () => {
    const packet = () =>
      Schema.Struct({
        version: SchemaBinary.uint32,
        offset: SchemaBinary.int32,
        sequence: SchemaBinary.uint64,
        timestamp: SchemaBinary.int64
      })
    const packets = [
      { version: 0, offset: -(2 ** 31), sequence: 0n, timestamp: -(2n ** 63n) },
      { version: 2 ** 32 - 1, offset: 2 ** 31 - 1, sequence: 2n ** 64n - 1n, timestamp: 2n ** 63n - 1n },
      { version: 1, offset: -1, sequence: 1n, timestamp: -1n }
    ]
    const ones = [1, 0, 0, 0, 0, 0, 0, 0]
    const allSet = [255, 255, 255, 255, 255, 255, 255, 255]

    it("writes little-endian four and eight byte payloads", () => {
      assert.deepStrictEqual([...encode(SchemaBinary.uint32, 1)], [5, 0x20, 1, 0, 0, 0])
      assert.deepStrictEqual([...encode(SchemaBinary.int32, -1)], [5, 0x20, 255, 255, 255, 255])
      assert.deepStrictEqual([...encode(SchemaBinary.uint64, 1n)], [9, 0x20, ...ones])
      assert.deepStrictEqual([...encode(SchemaBinary.int64, -1n)], [9, 0x20, ...allSet])
      // signedness is the schema's reading of the same bits
      assert.deepStrictEqual([...encode(SchemaBinary.uint64, 2n ** 64n - 1n)], [9, 0x20, ...allSet])
      for (const value of [0, 1, 2 ** 32 - 1]) sameNumber(roundtrip(SchemaBinary.uint32, value), value)
      for (const value of [-(2 ** 31), -1, 0, 2 ** 31 - 1]) sameNumber(roundtrip(SchemaBinary.int32, value), value)
      for (const value of [0n, 1n, 2n ** 64n - 1n]) assert.strictEqual(roundtrip(SchemaBinary.uint64, value), value)
      for (const value of [-(2n ** 63n), -1n, 0n, 2n ** 63n - 1n]) {
        assert.strictEqual(roundtrip(SchemaBinary.int64, value), value)
      }
      const short32 = SchemaBinary.toCodec(SchemaBinary.uint32)
      assert.match(schemaError(() => Schema.decodeUnknownSync(short32)(Uint8Array.of(3, 0x20, 1, 0))).message, /32/)
      const short64 = SchemaBinary.toCodec(SchemaBinary.int64)
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(short64)(Uint8Array.of(5, 0x20, 1, 0, 0, 0))).message,
        /64/
      )
    })

    it("tags struct fields fixed32 and keeps eight byte integers length-prefixed", () => {
      const Packet = packet()
      // length, envelope, tag 1 * 8 + fixed32, payload
      const Fixed32 = Schema.Struct({ n: SchemaBinary.uint32.pipe(SchemaBinary.fieldId(1)) })
      assert.deepStrictEqual([...encode(Fixed32, { n: 1 })], [6, 0x20, 14, 1, 0, 0, 0])
      // fixed64 belongs to f64, so eight byte integers ride the sized kind
      const Sized64 = Schema.Struct({ n: SchemaBinary.int64.pipe(SchemaBinary.fieldId(1)) })
      assert.deepStrictEqual([...encode(Sized64, { n: 1n })], [11, 0x20, 8, 8, ...ones])
      for (const value of packets) assert.deepStrictEqual(roundtrip(Packet, value), value)
      // extra checks and annotations keep the opt-in
      const Narrowed = SchemaBinary.uint32.annotate({ description: "small" }).check(Schema.isLessThan(10))
      assert.deepStrictEqual([...encode(Narrowed, 1)], [5, 0x20, 1, 0, 0, 0])
    })

    it("rejects out-of-range and non-integer values instead of wrapping, with or without the schema pass", () => {
      const Packet = packet()
      const cases: ReadonlyArray<readonly [Schema.Top, ReadonlyArray<unknown>]> = [
        [SchemaBinary.uint32, [-1, 2 ** 32, 1.5, Number.NaN, "1", 1n]],
        [SchemaBinary.int32, [-(2 ** 31) - 1, 2 ** 31, 0.5]],
        [SchemaBinary.uint64, [-1n, 2n ** 64n, 1]],
        [SchemaBinary.int64, [-(2n ** 63n) - 1n, 2n ** 63n, 1]]
      ]
      for (const [schema, values] of cases) {
        const codec = SchemaBinary.toCodec(schema as Schema.Codec<unknown>)
        for (const value of values) {
          schemaError(() => Schema.encodeUnknownSync(codec)(value))
          schemaError(() => Schema.encodeUnknownSync(codec, { disableChecks: true })(value))
        }
      }
      const codec = SchemaBinary.toCodec(SchemaBinary.uint32)
      assert.match(
        schemaError(() => Schema.encodeUnknownSync(codec, { disableChecks: true })(2 ** 32)).message,
        /32-bit|integer/
      )
      // the binary layer validates these on its own, so the schema pass is redundant
      assert.doesNotThrow(() => SchemaBinary.encoder(Packet, { dictionary: true }))
    })

    it("never reads another number form as a fixed-width integer, or the reverse", () => {
      const Number_ = Schema.Struct({ n: Schema.Number })
      // varint, decimal and f64 forms of a plain number field
      for (const n of [1, 1.5, Math.PI]) {
        const bytes = encode(Number_, { n })
        for (const Reader of [Schema.Struct({ n: SchemaBinary.int32 }), Schema.Struct({ n: SchemaBinary.int64 })]) {
          const error = schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader))(bytes))
          assert.match(error.message, /Missing key/)
          assert.include(error.message, "n")
        }
      }
      const fixed32 = encode(Schema.Struct({ n: SchemaBinary.uint32 }), { n: 1 })
      const fixed64 = encode(Schema.Struct({ n: SchemaBinary.int64 }), { n: 1n })
      for (const Reader of [Number_, Schema.Struct({ n: Schema.Int }), Schema.Struct({ n: Schema.BigInt })]) {
        const codec = SchemaBinary.toCodec(Reader)
        schemaError(() => Schema.decodeUnknownSync(codec)(fixed32))
        schemaError(() => Schema.decodeUnknownSync(codec)(fixed64))
      }
      // an optional reader skips the unknown shape like any other evolution
      const Optional = Schema.Struct({ n: Schema.optionalKey(Schema.Number) })
      assert.deepStrictEqual(Schema.decodeUnknownSync(SchemaBinary.toCodec(Optional))(fixed32), {})
      assert.deepStrictEqual(Schema.decodeUnknownSync(SchemaBinary.toCodec(Optional))(fixed64), {})
    })

    it("packs uniform arrays and row runs without per-element framing", () => {
      const Packet = packet()
      // length, envelope, count, packed payloads
      const uint32s = [10, 0x20, 2, 1, 0, 0, 0, 2, 0, 0, 0]
      assert.deepStrictEqual([...encode(Schema.Array(SchemaBinary.uint32), [1, 2])], uint32s)
      assert.deepStrictEqual([...encode(Schema.Array(SchemaBinary.uint64), [1n])], [10, 0x20, 1, ...ones])
      const int32s = [-(2 ** 31), -1, 0, 2 ** 31 - 1]
      assert.deepStrictEqual(roundtrip(Schema.Array(SchemaBinary.int32), int32s), int32s)
      const int64s = [-(2n ** 63n), -1n, 0n, 2n ** 63n - 1n]
      assert.deepStrictEqual(roundtrip(Schema.Array(SchemaBinary.int64), int64s), int64s)
      assert.deepStrictEqual(roundtrip(Schema.Array(SchemaBinary.uint32), []), [])

      assert.deepStrictEqual(roundtrip(Schema.Array(Packet), packets), packets)
      assert.deepStrictEqual(roundtripFingerprint(Schema.Array(Packet), packets), packets)
      // the row shape is declared once, so later rows all cost the same
      const one = encode(Schema.Array(Packet), packets.slice(0, 1)).length
      const two = encode(Schema.Array(Packet), packets.slice(0, 2)).length
      const three = encode(Schema.Array(Packet), packets).length
      assert.strictEqual(three - two, two - one)
    })

    it("fills positional fingerprint slots and tells the four widths apart", () => {
      const Packet = packet()
      const Pair = Schema.Struct({
        a: SchemaBinary.uint32.pipe(SchemaBinary.fieldId(1)),
        b: SchemaBinary.int64.pipe(SchemaBinary.fieldId(2))
      })
      assert.strictEqual(fingerprintFrame(Pair, { a: 1, b: 1n }).payload, [1, 0, 0, 0, ...ones].join(","))
      for (const value of packets) assert.deepStrictEqual(roundtripFingerprint(Packet, value), value)
      const fingerprints = new Set([
        fingerprintOf(SchemaBinary.uint32, 1),
        fingerprintOf(SchemaBinary.int32, 1),
        fingerprintOf(Schema.Int, 1),
        fingerprintOf(Schema.Number, 1),
        fingerprintOf(SchemaBinary.uint64, 1n),
        fingerprintOf(SchemaBinary.int64, 1n),
        fingerprintOf(Schema.BigInt, 1n),
        fingerprintOf(Schema.Date, new Date(1))
      ])
      assert.strictEqual(fingerprints.size, 8)
    })
  })

  describe("schema evolution", () => {
    it("skips unknown fields, accepts field reorder, and leaves missing optionals absent", () => {
      const Writer = Schema.Struct({ a: Schema.Number, extra: Schema.String, b: Schema.String })
      const Reader = Schema.Struct({ b: Schema.String, a: Schema.Number, optional: Schema.optionalKey(Schema.Boolean) })
      const bytes = encode(Writer, { a: 1, extra: "drop", b: "keep" })
      assert.deepStrictEqual(Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader))(bytes), { a: 1, b: "keep" })

      const OrderedA = Schema.Struct({ a: Schema.Number, b: Schema.String })
      const OrderedB = Schema.Struct({ b: Schema.String, a: Schema.Number })
      assert.deepStrictEqual([...encode(OrderedA, { a: 1, b: "x" })], [...encode(OrderedB, { a: 1, b: "x" })])
    })

    it("orders extra keys by raw UTF-8 whatever the insertion order", () => {
      const record = Schema.Record(Schema.String, Schema.Number)
      // Code unit order puts the surrogate pair first, raw UTF-8 does not.
      const wide = "\u{10000}"
      const replacement = "\uFFFD"
      assert.deepStrictEqual(
        [...encode(record, { [wide]: 1, [replacement]: 2 })],
        [...encode(record, { [replacement]: 2, [wide]: 1 })]
      )
      assert.deepStrictEqual(roundtrip(record, { [wide]: 1, [replacement]: 2 }), { [wide]: 1, [replacement]: 2 })
      assert.deepStrictEqual(
        [...encode(record, { b: 1, a: 2 })],
        [...encode(record, { a: 2, b: 1 })]
      )
    })

    it("keeps canonical key order when record shapes change within a frame", () => {
      const rows = Schema.Array(Schema.Record(Schema.String, Schema.Number))
      const mixed = [{ b: 2, a: 1 }, { a: 1, b: 2 }, { a: 1 }, { c: 3, a: 1 }, { a: 1, b: 2 }]
      assert.deepStrictEqual(roundtrip(rows, mixed), mixed)
      assert.deepStrictEqual(
        [...encode(rows, mixed)],
        [...encode(rows, [{ a: 1, b: 2 }, { b: 2, a: 1 }, { a: 1 }, { a: 1, c: 3 }, { b: 2, a: 1 }])]
      )
    })

    it("uses fieldId as the encoded-side field identity", () => {
      const Before = Schema.Struct({ oldName: Schema.String.pipe(SchemaBinary.fieldId(1)) })
      const After = Schema.Struct({ newName: Schema.String.pipe(SchemaBinary.fieldId(1)) })
      const bytes = encode(Before, { oldName: "value" })
      assert.deepStrictEqual(Schema.decodeUnknownSync(SchemaBinary.toCodec(After))(bytes), { newName: "value" })
      assert.throws(() => SchemaBinary.fieldId(0))
      assert.throws(() => SchemaBinary.fieldId(1.5))
    })

    it("packs explicit field ids with scalar wire kinds", () => {
      const schema = Schema.Struct({
        n: Schema.Number.pipe(SchemaBinary.fieldId(1)),
        flag: Schema.Boolean.pipe(SchemaBinary.fieldId(2)),
        text: Schema.String.pipe(SchemaBinary.fieldId(3))
      })
      const value = { n: 7, flag: true, text: "x" }

      assert.deepStrictEqual([...encode(schema, value)], [7, 0x20, 9, 14, 20, 24, 1, 120])
      assert.deepStrictEqual(roundtrip(schema, value), value)
    })

    it("rejects truncated and unterminated field tags without reading the next frame", () => {
      const schema = Schema.Struct({ flag: Schema.Boolean.pipe(SchemaBinary.fieldId(0xFFFFFFFF)) })
      const decode = Schema.decodeUnknownSync(SchemaBinary.toCodec(schema))
      const next = encode(schema, { flag: true }).slice()
      for (let length = 1; length <= 5; length++) {
        const frame = Uint8Array.from([length + 1, 0x20, ...new Array(length).fill(0x80)])
        const expected = length < 5 ? /complete value/ : /uvarint/
        assert.match(schemaError(() => decode(frame)).message, expected)
        const parser = SchemaBinary.parser(schema)
        assert.match(schemaError(() => parser.feedSync(concat(frame, next))).message, expected)
      }
    })

    it("validates the full fieldId range and ignores tuple annotations", () => {
      for (const id of [-1, Number.NaN, Number.POSITIVE_INFINITY, 0x1_0000_0000]) {
        assert.throws(() => SchemaBinary.fieldId(id), /integer in \[1, 4294967295\]/)
      }
      assert.doesNotThrow(() => SchemaBinary.fieldId(0xFFFFFFFF))

      const Max = Schema.Struct({ flag: Schema.Boolean.pipe(SchemaBinary.fieldId(0xFFFFFFFF)) })
      const maxBytes = encode(Max, { flag: true })
      assert.strictEqual(maxBytes.length, 7)
      assert.deepStrictEqual([...maxBytes.subarray(2)], [0xFC, 0xFF, 0xFF, 0xFF, 0x7F])
      assert.deepStrictEqual(roundtrip(Max, { flag: true }), { flag: true })

      const plain = Schema.Tuple([Schema.String])
      const annotated = Schema.Tuple([Schema.String.pipe(SchemaBinary.fieldId(123))])
      assert.deepStrictEqual([...encode(annotated, ["value"])], [...encode(plain, ["value"])])
    })

    it("keeps canonically distinct Unicode field names distinct", () => {
      const composed = "\u00E9"
      const decomposed = "e\u0301"
      const schema = Schema.Struct({ [composed]: Schema.String, [decomposed]: Schema.String })
      const value = { [composed]: "composed", [decomposed]: "decomposed" }

      assert.deepStrictEqual(roundtrip(schema, value), value)
    })

    it("skips unknown fields as opaque bytes and still rejects repeated unknown ids", () => {
      const Writer = Schema.Struct({ future: Schema.Uint8Array.pipe(SchemaBinary.fieldId(7)) })
      const Reader = Schema.Struct({})
      const bytes = encode(Writer, { future: Uint8Array.of(0x80, 0xFF, 0x10) })
      assert.deepStrictEqual(Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader))(bytes), {})

      const field = bytes.slice(2)
      const duplicate = concat(Uint8Array.of(1 + field.length * 2, 0x20), field, field)
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader))(duplicate)).message,
        /unique field ids/
      )
    })

    it("skips every scalar wire shape for unknown fields", () => {
      const Reader = Schema.Struct({})
      const bytes = Uint8Array.of(
        10,
        0x20,
        7 * 8 + 5,
        0,
        0,
        8 * 8 + 6,
        0,
        0,
        0,
        0,
        9 * 8 + 7
      )

      assert.deepStrictEqual(Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader))(bytes), {})
    })

    it("skips an unknown union member on an optional struct field", () => {
      const A = Schema.Struct({ _tag: Schema.Literal("A"), n: Schema.Number })
      const B = Schema.Struct({ _tag: Schema.Literal("B"), text: Schema.String })
      const Writer = Schema.Struct({ event: Schema.optionalKey(Schema.Union([A, B])) })
      const Reader = Schema.Struct({ event: Schema.optionalKey(Schema.Union([A])) })
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader))(encode(Writer, { event: { _tag: "B", text: "new" } })),
        {}
      )
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader))(encode(Writer, { event: { _tag: "A", n: 1 } })),
        { event: { _tag: "A", n: 1 } }
      )
    })

    it("keeps tuple sentinels in variant payloads", () => {
      const A = Schema.Tuple([Schema.Literal("A"), Schema.Number])
      const B = Schema.Tuple([Schema.Literal("B"), Schema.String])
      const schema = Schema.Union([A, B])
      assert.deepStrictEqual(roundtrip(schema, ["A", 1]), ["A", 1])
      assert.deepStrictEqual(roundtrip(schema, ["B", "value"]), ["B", "value"])
    })

    it("rejects unknown union members in positional slots", () => {
      const A = Schema.Struct({ _tag: Schema.Literal("A") })
      const B = Schema.Struct({ _tag: Schema.Literal("B") })
      const WriterArray = Schema.Array(Schema.Union([A, B]))
      const ReaderArray = Schema.Array(Schema.Union([A]))
      assert.match(
        schemaError(() =>
          Schema.decodeUnknownSync(SchemaBinary.toCodec(ReaderArray))(encode(WriterArray, [{ _tag: "B" }]))
        ).message,
        /Missing key/
      )

      const WriterTuple = Schema.Tuple([Schema.optionalKey(Schema.Union([A, B]))])
      const ReaderTuple = Schema.Tuple([Schema.optionalKey(Schema.Union([A]))])
      assert.match(
        schemaError(() =>
          Schema.decodeUnknownSync(SchemaBinary.toCodec(ReaderTuple))(encode(WriterTuple, [{ _tag: "B" }]))
        ).message,
        /known union member/
      )
    })

    it("reports the array or tuple index for an unknown positional union member", () => {
      const A = Schema.Struct({ _tag: Schema.Literal("A") })
      const B = Schema.Struct({ _tag: Schema.Literal("B") })
      const WriterArray = Schema.Struct({ xs: Schema.Array(Schema.Union([A, B])) })
      const ReaderArray = Schema.Struct({ xs: Schema.Array(Schema.Union([A])) })
      assert.match(
        schemaError(() =>
          Schema.decodeUnknownSync(SchemaBinary.toCodec(ReaderArray))(
            encode(WriterArray, { xs: [{ _tag: "B" }] })
          )
        ).message,
        /Missing key\n  at \["xs"\]\[0\]/
      )

      const WriterTuple = Schema.Struct({ xs: Schema.Tuple([Schema.String, Schema.Union([A, B])]) })
      const ReaderTuple = Schema.Struct({ xs: Schema.Tuple([Schema.String, Schema.Union([A])]) })
      assert.match(
        schemaError(() =>
          Schema.decodeUnknownSync(SchemaBinary.toCodec(ReaderTuple))(
            encode(WriterTuple, { xs: ["head", { _tag: "B" }] })
          )
        ).message,
        /Missing key\n  at \["xs"\]\[1\]/
      )
    })

    it("uses kind tags for mixed enums", () => {
      const Mixed = { Text: "text", Code: 1 } as const
      const schema = Schema.Enum(Mixed)
      assert.strictEqual(roundtrip(schema, Mixed.Text), "text")
      assert.strictEqual(roundtrip(schema, Mixed.Code), 1)
    })

    it("encodes record entries in the reserved field zero map", () => {
      const schema = Schema.Record(Schema.String, Schema.Number)
      const value = { z: 1, a: 2 }
      assert.deepStrictEqual(roundtrip(schema, value), value)
      assert.deepStrictEqual([...encode(schema, value)], [...encode(schema, { a: 2, z: 1 })])
    })

    it("preserves ordinary object properties when decoding wide structs", () => {
      const fields = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`f${i}`, Schema.Number]))
      const schema = Schema.Struct({
        ...fields,
        ["__proto__"]: Schema.String,
        constructor: Schema.String,
        absent: Schema.optionalKey(Schema.String)
      })
      const value = {
        ...Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`f${i}`, i])),
        ["__proto__"]: "own",
        constructor: "also own"
      }
      const frame = encode(schema, value).slice()
      for (
        const decoded of [
          Schema.decodeUnknownSync(SchemaBinary.toCodec(schema))(frame),
          SchemaBinary.parser(schema).feedSync(frame)[0]
        ]
      ) {
        assert.strictEqual(Object.getPrototypeOf(decoded), Object.prototype)
        assert.deepStrictEqual(Object.getOwnPropertyDescriptors(decoded), Object.getOwnPropertyDescriptors(value))
        assert.isFalse(Object.hasOwn(decoded, "absent"))
      }
    })

    it("round-trips __proto__ named fields without changing the prototype", () => {
      const schema = Schema.Struct({ ["__proto__"]: Schema.String, ok: Schema.String })
      const value = { ["__proto__"]: "named", ok: "yes" }

      for (const result of [roundtrip(schema, value), roundtripFingerprint(schema, value)]) {
        assert.strictEqual(Object.getPrototypeOf(result), Object.prototype)
        assert.isTrue(Object.prototype.propertyIsEnumerable.call(result, "__proto__"))
        assert.strictEqual(result.__proto__, "named")
        assert.strictEqual(({} as Record<string, unknown>).polluted, undefined)
      }
    })

    it("round-trips __proto__ record entries with object values without changing the prototype", () => {
      const schema = Schema.Record(Schema.String, Schema.Struct({ polluted: Schema.Boolean }))
      const value = { ["__proto__"]: { polluted: true } }

      for (const result of [roundtrip(schema, value), roundtripFingerprint(schema, value)]) {
        assert.strictEqual(Object.getPrototypeOf(result), Object.prototype)
        assert.isTrue(Object.prototype.propertyIsEnumerable.call(result, "__proto__"))
        assert.deepStrictEqual(result.__proto__, { polluted: true })
        assert.strictEqual(({} as Record<string, unknown>).polluted, undefined)
      }
    })

    it("round-trips __proto__ tagged-union sentinels without changing the prototype", () => {
      const A = Schema.Struct({ ["__proto__"]: Schema.Literal("A"), value: Schema.String })
      const B = Schema.Struct({ ["__proto__"]: Schema.Literal("B"), value: Schema.String })
      const schema = Schema.Union([A, B])
      const value = { ["__proto__"]: "A" as const, value: "a" }

      for (const result of [roundtrip(schema, value), roundtripFingerprint(schema, value)]) {
        assert.strictEqual(Object.getPrototypeOf(result), Object.prototype)
        assert.isTrue(Object.prototype.propertyIsEnumerable.call(result, "__proto__"))
        assert.strictEqual(result.__proto__, "A")
        assert.strictEqual(({} as Record<string, unknown>).polluted, undefined)
      }
    })
  })

  describe("struct row runs", () => {
    const Row = Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      tags: Schema.Array(Schema.String),
      attributes: Schema.Record(Schema.String, Schema.String)
    })
    const rows = Array.from({ length: 6 }, (_, index) => ({
      id: `row-${index}`,
      label: index % 2 === 0 ? "even" : "odd",
      tags: index % 3 === 0 ? ["red", "blue"] : ["blue"],
      attributes: { region: "eu", worker: `w${index}` }
    }))
    const nonEmptyRows = rows as [typeof rows[number], ...Array<typeof rows[number]>]

    it("shares field ids and repeated strings across rows", () => {
      assert.deepStrictEqual(roundtrip(Schema.Array(Row), rows), rows)
      assert.deepStrictEqual(roundtrip(Schema.NonEmptyArray(Row), nonEmptyRows), nonEmptyRows)
      const one = encode(Schema.Array(Row), rows.slice(0, 1)).length
      const six = encode(Schema.Array(Row), rows).length
      assert.isBelow(six, one * 6)
    })

    it("keeps evolution rules inside a run", () => {
      const Reader = Schema.Struct({
        tags: Schema.Array(Schema.String),
        id: Schema.String,
        later: Schema.optionalKey(Schema.Boolean)
      })
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(SchemaBinary.toCodec(Schema.Array(Reader)))(encode(Schema.Array(Row), rows)),
        rows.map(({ id, tags }) => ({ id, tags }))
      )
    })

    it("declares a new shape whenever the present fields change", () => {
      assert.deepStrictEqual(roundtrip(Schema.Array(Varying), varying), varying)
    })

    it("interns index signature keys on the row struct itself", () => {
      const WithRest = Schema.StructWithRest(Schema.Struct({ id: Schema.String }), [
        Schema.Record(Schema.String, Schema.String)
      ])
      const values = [{ id: "a", note: "1" }, { id: "b", note: "2" }, { id: "c" }]
      assert.deepStrictEqual(roundtrip(Schema.Array(WithRest), values), values)
    })

    it("runs nested inside a run", () => {
      const Inner = Schema.Struct({ k: Schema.String, v: Schema.String })
      const Outer = Schema.Struct({ name: Schema.String, items: Schema.Array(Inner) })
      const outers = Array.from({ length: 4 }, (_, index) => ({
        name: `n${index}`,
        items: [{ k: "a", v: "1" }, { k: "b", v: "1" }]
      }))
      assert.deepStrictEqual(roundtrip(Schema.Array(Outer), outers), outers)
    })

    it("keeps rows independent past the 30 field shape limit", () => {
      const fields: Record<string, Schema.String> = {}
      const value: Record<string, string> = {}
      for (let i = 0; i < 35; i++) {
        fields[`f${i}`] = Schema.String
        value[`f${i}`] = `v${i}`
      }
      const Wide = Schema.Struct(fields)
      assert.deepStrictEqual(roundtrip(Schema.Array(Wide), [value, value, value]), [value, value, value])
    })

    it("rejects an unknown row shape and an out of range back-reference", () => {
      const Simple = Schema.Array(Schema.Struct({ a: Schema.String }))
      const codec = SchemaBinary.toCodec(Simple)
      // The second row reuses shape 0 and back-references the first `a`, so its
      // last two bytes are the shape code and the region code.
      const bytes = encode(Simple, [{ a: "x" }, { a: "x" }])
      assert.deepStrictEqual([...bytes.subarray(bytes.length - 2)], [1, 1])

      const unknownShape = bytes.slice()
      unknownShape[unknownShape.length - 2] = 9
      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(unknownShape)).message, /row shape/)

      const unknownRef = bytes.slice()
      unknownRef[unknownRef.length - 1] = 5
      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(unknownRef)).message, /back-reference/)
    })

    it("keeps a skipped field's own run out of the reader's tables", () => {
      const Writer = Schema.Struct({
        keep: Schema.String,
        gone: Schema.Array(Schema.Struct({ p: Schema.String, q: Schema.String }))
      })
      const Reader = Schema.Struct({ keep: Schema.String })
      const values = Array.from({ length: 4 }, (_, index) => ({
        keep: `k${index}`,
        gone: [{ p: "z", q: "z" }, { p: "z", q: "z" }]
      }))
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(SchemaBinary.toCodec(Schema.Array(Reader)))(encode(Schema.Array(Writer), values)),
        values.map(({ keep }) => ({ keep }))
      )
    })

    it("interns every index signature key, including ones it has no signature for", () => {
      const Writer = Schema.Struct({ attrs: Schema.Record(Schema.String, Schema.String) })
      const Reader = Schema.Struct({
        attrs: Schema.Record(
          Schema.String.check(Schema.makeFilter((key: string) => key.startsWith("keep"))),
          Schema.String
        )
      })
      // The reader drops `drop` but must still number it, or row 2's reference
      // to `keep1` resolves to `keep2`.
      const values = [
        { attrs: { drop: "d", keep1: "a" } },
        { attrs: { keep2: "b" } },
        { attrs: { keep1: "c" } }
      ]
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(SchemaBinary.toCodec(Schema.Array(Reader)))(encode(Schema.Array(Writer), values)),
        [{ attrs: { keep1: "a" } }, { attrs: { keep2: "b" } }, { attrs: { keep1: "c" } }]
      )
    })

    it("keeps two fields sharing one layout on separate tables", () => {
      const Writer = Schema.Struct({ keep: Schema.String, gone: Schema.String })
      const Reader = Schema.Struct({ keep: Schema.String })
      const values = [
        { keep: "first", gone: "other" },
        { keep: "other", gone: "first" },
        { keep: "first", gone: "first" }
      ]
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(SchemaBinary.toCodec(Schema.Array(Reader)))(encode(Schema.Array(Writer), values)),
        values.map(({ keep }) => ({ keep }))
      )
    })

    it("holds references past the point a slot switches to a map", () => {
      const Many = Schema.Struct({ v: Schema.String })
      const many = Array.from({ length: 60 }, (_, index) => ({ v: `v${index % 21}` }))
      assert.deepStrictEqual(roundtrip(Schema.Array(Many), many), many)
    })

    it("round-trips a slot that stops interning values that never repeat", () => {
      const Many = Schema.Struct({ v: Schema.String })
      // All-distinct values disable the writer's table at the decide point;
      // repeats past it are written literally and must still round-trip.
      const many = Array.from({ length: 160 }, (_, index) => ({ v: `value-${index % 80}` }))
      assert.deepStrictEqual(roundtrip(Schema.Array(Many), many), many)
      const keyed = Schema.Struct({ attributes: Schema.Record(Schema.String, Schema.String) })
      const rows = Array.from({ length: 160 }, (_, index) => ({
        attributes: { [`key-${index % 80}`]: `w${index}` }
      }))
      assert.deepStrictEqual(roundtrip(Schema.Array(keyed), rows), rows)
    })

    it("gives each recursive occurrence its own run", () => {
      interface Node {
        readonly name: string
        readonly children: ReadonlyArray<Node>
      }
      const Node = Schema.Struct({
        name: Schema.String,
        children: Schema.Array(Schema.suspend((): Schema.Codec<Node> => Node))
      })
      const tree = [
        { name: "a", children: [{ name: "x", children: [] }, { name: "x", children: [] }] },
        { name: "a", children: [{ name: "y", children: [{ name: "x", children: [] }] }] }
      ]
      assert.deepStrictEqual(roundtrip(Schema.Array(Node), tree), tree)
    })

    it("reports the row index and field name for a missing key", () => {
      const Required = Schema.Struct({ a: Schema.String, b: Schema.String })
      assert.match(
        schemaError(() =>
          Schema.encodeUnknownSync(SchemaBinary.toCodec(Schema.Array(Required)))(
            [{ a: "1", b: "2" }, { a: "1" } as never]
          )
        ).message,
        /Missing key\n  at \[1\]\["b"\]/
      )
    })

    it("runs rows in fingerprint mode with mask-declared shapes", () => {
      assert.deepStrictEqual(roundtripFingerprint(Schema.Array(Row), rows), rows)
      // repeated strings are interned across rows
      const one = encodeFingerprint(Schema.Array(Row), rows.slice(0, 1)).length
      const six = encodeFingerprint(Schema.Array(Row), rows).length
      assert.isBelow(six, one * 6)
      // the mask shape has no id list, so fingerprint rows undercut default rows
      assert.isBelow(six, encode(Schema.Array(Row), rows).length)
    })

    it("declares fingerprint shapes whenever the present fields change", () => {
      assert.deepStrictEqual(roundtripFingerprint(Schema.Array(Varying), varying), varying)
    })

    it("rejects a fingerprint shape mask with unknown bits", () => {
      const codec = SchemaBinary.toCodec(Schema.Array(Row), { fingerprint: true })
      const bytes = Schema.encodeUnknownSync(codec)(rows.slice(0, 1)).slice()
      // length | envelope | 8-byte fingerprint | count | row length | code 0 | mask
      assert.strictEqual(bytes[12], 0)
      bytes[13] = 0x7F
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(codec)(bytes)).message,
        /known row shape/
      )
    })
  })

  describe("parser", () => {
    it("accepts empty input and spends the parser after a successful end", () => {
      const parser = SchemaBinary.parser(Schema.String)
      assert.deepStrictEqual(parser.feedSync(new Uint8Array()), [])
      parser.endSync()
      assert.match(schemaError(() => parser.endSync()).message, /parser is spent/)
    })

    it("parses concatenated frames split across chunks", () => {
      const schema = Schema.Struct({ a: Schema.Number })
      const first = encode(schema, { a: 1 })
      const second = encode(schema, { a: 2 })
      const bytes = concat(first, second)
      const parser = SchemaBinary.parser(schema)
      assert.deepStrictEqual(parser.feedSync(bytes.slice(0, first.length + 3)), [{ a: 1 }])
      assert.deepStrictEqual(parser.feedSync(bytes.slice(first.length + 3)), [{ a: 2 }])
      parser.endSync()
      assert.match(schemaError(() => parser.feedSync(new Uint8Array())).message, /parser is spent/)
    })

    it("parses exact nested structs, arrays, and string records", () => {
      const schema = Schema.Struct({
        id: Schema.Number,
        active: Schema.Boolean,
        tags: Schema.Array(Schema.String),
        metrics: Schema.Record(Schema.String, Schema.Number)
      })
      const value = { id: 1, active: true, tags: ["a", "b"], metrics: { x: 1, y: 2 } }
      const parser = SchemaBinary.parser(schema)

      assert.deepStrictEqual(parser.feedSync(encode(schema, value)), [value])
      parser.endSync()
    })

    it("fails deeply nested recursive frames with SchemaError", () => {
      type Nested = ReadonlyArray<Nested>
      let Nested: Schema.Codec<Nested>
      Nested = Schema.Array(Schema.suspend(() => Nested))
      const parser = SchemaBinary.parser(Nested)

      assert.match(schemaError(() => parser.feedSync(nestedArrayFrame(10_000))).message, /nesting depth at most/)
      assert.match(schemaError(() => parser.feedSync(new Uint8Array())).message, /parser is spent/)
    })

    it("keeps __proto__ safe on the exact parser path", () => {
      const schema = Schema.Struct({ ["__proto__"]: Schema.String, value: Schema.Number })
      const value = { ["__proto__"]: "own", value: 1 }
      const parser = SchemaBinary.parser(schema)
      const [result] = parser.feedSync(encode(schema, value))

      assert.strictEqual(Object.getPrototypeOf(result), Object.prototype)
      assert.isTrue(Object.prototype.propertyIsEnumerable.call(result, "__proto__"))
      assert.strictEqual(result.__proto__, "own")
      assert.strictEqual(({} as Record<string, unknown>).polluted, undefined)
      parser.endSync()
    })

    it("retains Schema predicates erased by the binary layout", () => {
      const rejects = (
        reader: Schema.Constraint,
        writer: Schema.Codec<unknown, unknown>,
        value: unknown
      ) => {
        const parser = SchemaBinary.parser(reader)
        assert.isTrue(Schema.isSchemaError(schemaError(() => parser.feedSync(encode(writer, value)))))
      }

      rejects(Schema.TemplateLiteral(["a"]), Schema.String, "zzz")
      rejects(Schema.Literal("a"), Schema.String, "zzz")
      rejects(Schema.Enum({ A: "a", B: "b" }), Schema.String, "zzz")
      rejects(Schema.UniqueSymbol(Symbol.for("expected")), Schema.Symbol, Symbol.for("other"))
      rejects(Schema.ObjectKeyword, Schema.Unknown, 1)
    })

    it("retains Schema parsing for numeric record keys", () => {
      const Writer = Schema.Record(Schema.String, Schema.Number)
      const Reader = Schema.Record(Schema.Number, Schema.Number)
      const parser = SchemaBinary.parser(Reader)

      assert.deepStrictEqual(parser.feedSync(encode(Writer, { "01": 1, "1e2": 2, "-0": 3 })), [{
        "0": 3,
        "1": 1,
        "100": 2
      }])
      parser.endSync()
    })

    it("retains transformations, checks, unions, declarations, and recursive validation", () => {
      const transformed = SchemaBinary.parser(Schema.NumberFromString)
      assert.deepStrictEqual(transformed.feedSync(encode(Schema.NumberFromString, 123)), [123])
      transformed.endSync()

      const NonNegative = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))
      assert.match(
        schemaError(() => SchemaBinary.parser(NonNegative).feedSync(encode(Schema.Number, -1))).message,
        /greater than or equal to 0/
      )

      const CheckedUnion = Schema.Union([NonNegative, Schema.String])
      const BroadUnion = Schema.Union([Schema.Number, Schema.String])
      assert.match(
        schemaError(() => SchemaBinary.parser(CheckedUnion).feedSync(encode(BroadUnion, -1))).message,
        /greater than or equal to 0/
      )

      const CheckedOption = Schema.Option(NonNegative)
      const BroadOption = Schema.Option(Schema.Number)
      assert.match(
        schemaError(() => SchemaBinary.parser(CheckedOption).feedSync(encode(BroadOption, Option.some(-1)))).message,
        /greater than or equal to 0/
      )

      interface Node {
        readonly value: number
        readonly children: ReadonlyArray<Node>
      }
      let Writer: Schema.Codec<Node>
      Writer = Schema.Struct({
        value: Schema.Number,
        children: Schema.Array(Schema.suspend(() => Writer))
      })
      let Reader: Schema.Codec<Node>
      Reader = Schema.Struct({
        value: NonNegative,
        children: Schema.Array(Schema.suspend(() => Reader))
      })
      const invalid = { value: 1, children: [{ value: -1, children: [] }] }
      assert.match(
        schemaError(() => SchemaBinary.parser(Reader).feedSync(encode(Writer, invalid))).message,
        /greater than or equal to 0/
      )
    })

    it("retains partial frames across one-byte feeds", () => {
      const bytes = concat(...Array.from({ length: 100 }, (_, i) => encode(Schema.Number, i)))
      const parser = SchemaBinary.parser(Schema.Number)
      const values: Array<number> = []
      for (const byte of bytes) values.push(...parser.feedSync(Uint8Array.of(byte)))
      parser.endSync()
      assert.deepStrictEqual(values, Array.from({ length: 100 }, (_, i) => i))
    })

    it("waits for a fragmented multi-byte frame header", () => {
      const value = "x".repeat(300)
      const bytes = encode(Schema.String, value)
      const parser = SchemaBinary.parser(Schema.String)

      assert.deepStrictEqual(parser.feedSync(bytes.slice(0, 1)), [])
      assert.deepStrictEqual(parser.feedSync(bytes.slice(1)), [value])
      parser.endSync()
    })

    it("uses the bigint header path for longer safe lengths", () => {
      // Canonical uvarint(Number.MAX_SAFE_INTEGER): seven continuation groups
      // followed by the final four bits. maxFrameSize rejects it before the
      // parser waits for an impractically large body.
      const bytes = Uint8Array.of(0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x0F)
      const parser = SchemaBinary.parser(Schema.String, { maxFrameSize: 1 })

      assert.deepStrictEqual(parser.feedSync(bytes.slice(0, 7)), [])
      assert.match(schemaError(() => parser.feedSync(bytes.slice(7))).message, /frame within maxFrameSize/)
    })

    it("keeps parser index-signature caching bounded with FIFO eviction", () => {
      let checks = 0
      const Key = Schema.String.check(Schema.makeFilter((_: string) => {
        checks++
        return true
      }))
      const Writer = Schema.Record(Schema.String, Schema.Number)
      const parser = SchemaBinary.parser(Schema.Record(Key, Schema.Number))
      const feed = (key: string) => {
        const value = { [key]: 1 }
        assert.deepStrictEqual(parser.feedSync(encode(Writer, value)), [value])
      }

      // The parser cache holds 256 attacker-controlled (layout, key) pairs.
      // The 257th evicts key-0, while key-1 remains cached.
      for (let i = 0; i < 257; i++) feed(`key-${i}`)
      const beforeHit = checks
      feed("key-1")
      const hitChecks = checks - beforeHit
      const beforeMiss = checks
      feed("key-0")
      const missChecks = checks - beforeMiss

      assert.strictEqual(missChecks, hitChecks + 1)
      parser.endSync()
    })

    it("does not thrash the index-signature cache above its bound", () => {
      let checks = 0
      const Key = Schema.String.check(Schema.makeFilter((_: string) => {
        checks++
        return true
      }))
      const Writer = Schema.Record(Schema.String, Schema.Number)
      const Reader = Schema.Record(Key, Schema.Number)
      const allHitParser = SchemaBinary.parser(Reader)
      const allHitValue = Object.fromEntries(Array.from({ length: 256 }, (_, index) => [`hit-${index}`, index]))
      const allHitBytes = encode(Writer, allHitValue)

      assert.deepStrictEqual(allHitParser.feedSync(allHitBytes), [allHitValue])
      const beforeAllHit = checks
      assert.deepStrictEqual(allHitParser.feedSync(allHitBytes), [allHitValue])
      const allHitChecksPerKey = (checks - beforeAllHit) / 256
      allHitParser.endSync()

      const parser = SchemaBinary.parser(Reader)
      const value = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`key-${index}`, index]))
      const bytes = encode(Writer, value)

      assert.deepStrictEqual(parser.feedSync(bytes), [value])
      const firstChecks = checks
      assert.deepStrictEqual(parser.feedSync(bytes), [value])
      const secondChecks = checks - firstChecks
      const misses = secondChecks - allHitChecksPerKey * 300

      // Derive the decoder's per-key work from a fully warm parser. Each cache
      // miss adds one classification check beyond that all-hit baseline.
      assert.strictEqual(misses, 45)
      parser.endSync()
    })

    it("isolates index-signature caches by parser options", () => {
      const Key = Schema.String.check(Schema.makeFilter((key: string) => key.startsWith("allowed-")))
      const Writer = Schema.Record(Schema.String, Schema.Number)
      const Reader = Schema.Record(Key, Schema.Number)
      const bytes = encode(Writer, { denied: 1 })
      const strict = SchemaBinary.parser(Reader)
      const unchecked = SchemaBinary.parser(Reader, { disableChecks: true })

      assert.deepStrictEqual(strict.feedSync(bytes), [{}])
      assert.deepStrictEqual(unchecked.feedSync(bytes), [{ denied: 1 }])
      strict.endSync()
      unchecked.endSync()
    })

    it("keeps nested SchemaBinary decodes independent from the outer reader", () => {
      const Inner = Schema.Struct({ id: Schema.Number, label: Schema.String })
      const Outer = Schema.Struct({ id: Schema.String, inner: SchemaBinary.toCodec(Inner) })
      const first = { id: "first", inner: { id: 1, label: "one" } }
      const second = { id: "second", inner: { id: 2, label: "two" } }
      const parser = SchemaBinary.parser(Outer)

      assert.deepStrictEqual(parser.feedSync(concat(encode(Outer, first), encode(Outer, second))), [first, second])
      parser.endSync()
    })

    it("returns a checked-out one-shot reader after an exceptional decode", () => {
      const codec = SchemaBinary.toCodec(Schema.String)
      const decode = Schema.decodeUnknownSync(codec)

      assert.match(schemaError(() => decode(Uint8Array.of(2, 0x20, 0xFF))).message, /utf-8/)
      assert.strictEqual(decode(encode(Schema.String, "after failure")), "after failure")
    })

    it("delivers completed values before reporting a later failure", () => {
      const good = encode(Schema.Number, 1)
      const bad = encode(Schema.Number, 2).slice(0, 2)
      const parser = SchemaBinary.parser(Schema.Number)
      assert.deepStrictEqual(parser.feedSync(concat(good, bad)), [1])
      assert.match(schemaError(() => parser.endSync()).message, /complete value/)
      assert.match(schemaError(() => parser.feedSync(new Uint8Array())).message, /parser is spent/)
    })

    it("stashes a malformed complete frame after returning earlier values", () => {
      const good = encode(Schema.Number, 1)
      const bad = encode(Schema.Number, 2).slice()
      bad[1] = 0x10
      const parser = SchemaBinary.parser(Schema.Number)

      assert.deepStrictEqual(parser.feedSync(concat(good, bad)), [1])
      assert.match(schemaError(() => parser.feedSync(new Uint8Array())).message, /version 2 envelope, flags 0/)
      assert.match(schemaError(() => parser.endSync()).message, /parser is spent/)
    })

    it("enforces maxFrameSize", () => {
      const bytes = encode(Schema.String, "too large")
      const parser = SchemaBinary.parser(Schema.String, { maxFrameSize: 2 })
      assert.match(schemaError(() => parser.feedSync(bytes)).message, /frame within maxFrameSize/)

      const exact = SchemaBinary.parser(Schema.String, { maxFrameSize: bytes[0] })
      assert.deepStrictEqual(exact.feedSync(bytes), ["too large"])
      exact.endSync()
    })

    it("fails a ten-byte unterminated length immediately", () => {
      const bytes = new Uint8Array(10).fill(0x80)
      const parser = SchemaBinary.parser(Schema.String, { reportInput: true })
      const error = schemaError(() => parser.feedSync(bytes))
      assert.match(error.message, /uvarint/)
      assert.isTrue(SchemaIssue.hasInput(error.issue))
    })

    it("rejects a terminated header above the safe-integer bound", () => {
      const bytes = Uint8Array.of(0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10)
      const parser = SchemaBinary.parser(Schema.String)

      assert.match(schemaError(() => parser.feedSync(bytes)).message, /safe integer length/)
      assert.match(schemaError(() => parser.feedSync(new Uint8Array())).message, /parser is spent/)
    })

    it.effect("wraps feed and end in SchemaError effects", () =>
      Effect.gen(function*() {
        const parser = SchemaBinary.parser(Schema.Number)
        const values = yield* parser.feed(encode(Schema.Number, 1))
        assert.deepStrictEqual(values, [1])
        yield* parser.end
      }))

    it.effect("fails malformed feed and truncated end through the Effect surface", () =>
      Effect.gen(function*() {
        const malformed = SchemaBinary.parser(Schema.Boolean)
        const feedError = yield* malformed.feed(Uint8Array.of(2, 0x20, 2)).pipe(Effect.flip)
        assert.isTrue(Schema.isSchemaError(feedError))

        const truncated = SchemaBinary.parser(Schema.String)
        yield* truncated.feed(Uint8Array.of(2, 0x20))
        const endError = yield* truncated.end.pipe(Effect.flip)
        assert.isTrue(Schema.isSchemaError(endError))
      }))
  })

  describe("native declarations", () => {
    it("round-trips bigint, Date, bytes, Option, and Result", () => {
      assert.strictEqual(roundtrip(Schema.BigInt, -12345678901234567890n), -12345678901234567890n)
      assert.strictEqual(roundtrip(Schema.Date, new Date(-123456789)).getTime(), -123456789)
      assert.deepStrictEqual([...roundtrip(Schema.Uint8Array, Uint8Array.of(0, 1, 255))], [0, 1, 255])

      const option = roundtrip(Schema.Option(Schema.String), Option.some("value"))
      assert.isTrue(Option.isSome(option))
      if (Option.isSome(option)) assert.strictEqual(option.value, "value")

      const result = roundtrip(Schema.Result(Schema.Number, Schema.String), Result.fail("error"))
      assert.isTrue(Result.isFailure(result))
      if (Result.isFailure(result)) assert.strictEqual(result.failure, "error")
    })

    it("round-trips Duration and normalized BigDecimal", () => {
      const duration = roundtrip(Schema.Duration, Duration.millis(1.5))
      assert.strictEqual(Duration.toNanosUnsafe(duration), 1_500_000n)
      assert.strictEqual(roundtrip(Schema.Duration, Duration.infinity), Duration.infinity)
      assert.strictEqual(roundtrip(Schema.Duration, Duration.negativeInfinity), Duration.negativeInfinity)
      assert.strictEqual(Duration.toNanosUnsafe(roundtrip(Schema.Duration, Duration.nanos(-7n))), -7n)

      const decimal = roundtrip(Schema.BigDecimal, BigDecimal.make(100n, 2))
      assert.strictEqual(decimal.value, 1n)
      assert.strictEqual(decimal.scale, 0)
      assert.deepStrictEqual(roundtrip(Schema.BigDecimal, BigDecimal.make(-123n, -4)), BigDecimal.make(-123n, -4))
    })

    it("round-trips the empty and success branches of native sums", () => {
      assert.isTrue(Option.isNone(roundtrip(Schema.Option(Schema.String), Option.none())))

      const result = roundtrip(Schema.Result(Schema.Number, Schema.String), Result.succeed(42))
      assert.isTrue(Result.isSuccess(result))
      if (Result.isSuccess(result)) assert.strictEqual(result.success, 42)

      const exit = roundtrip(Schema.Exit(Schema.Number, Schema.String, Schema.Unknown), Exit.succeed(42))
      assert.isTrue(Exit.isSuccess(exit))
      if (Exit.isSuccess(exit)) assert.strictEqual(exit.value, 42)
    })

    it("skips future CauseReason tags inside Cause", () => {
      const schema = Schema.Cause(Schema.String, Schema.Unknown)
      const bytes = Uint8Array.of(7, 0x20, 2, 1, 99, 2, 0, 0x78)
      const decoded = Schema.decodeUnknownSync(SchemaBinary.toCodec(schema))(bytes)

      assert.strictEqual(decoded.reasons.length, 1)
      assert.strictEqual(decoded.reasons[0]._tag, "Fail")
      assert.strictEqual((decoded.reasons[0] as Cause.Fail<string>).error, "x")
      assert.match(
        schemaError(() =>
          Schema.decodeUnknownSync(SchemaBinary.toCodec(Schema.CauseReason(Schema.String, Schema.Unknown)))(
            Uint8Array.of(2, 0x20, 99)
          )
        ).message,
        /Missing key/
      )
    })

    it("round-trips UTC and zoned DateTime values", () => {
      const utc = DateTime.makeUnsafe(-123456789)
      assert.strictEqual(DateTime.toEpochMillis(roundtrip(Schema.DateTimeUtc, utc)), -123456789)

      for (
        const zoned of [
          DateTime.makeZonedUnsafe(123456789, { timeZone: 3_600_000 }),
          DateTime.makeZonedUnsafe(123456789, { timeZone: "Europe/London" })
        ]
      ) {
        const decoded = roundtrip(Schema.DateTimeZoned, zoned)
        assert.strictEqual(DateTime.toEpochMillis(decoded), DateTime.toEpochMillis(zoned))
        assert.strictEqual(DateTime.zoneToString(decoded.zone), DateTime.zoneToString(zoned.zone))
      }
    })

    it("validates DateTimeUtc epoch millisecond boundaries", () => {
      const codec = SchemaBinary.toCodec(Schema.DateTimeUtc)
      for (const millis of [-8_640_000_000_000_000n, 8_640_000_000_000_000n]) {
        const decoded = Schema.decodeUnknownSync(codec)(int64Frame(millis))
        assert.strictEqual(DateTime.toEpochMillis(decoded), Number(millis))
      }
      for (const millis of [-8_640_000_000_000_001n, 8_640_000_000_000_001n]) {
        assert.match(
          schemaError(() => Schema.decodeUnknownSync(codec)(int64Frame(millis))).message,
          /valid DateTime/
        )
      }
    })

    it("round-trips Exit, Cause, and CauseReason", () => {
      const causeSchema = Schema.Cause(Schema.String, Schema.Unknown)
      const cause = Cause.fromReasons([
        Cause.makeFailReason("boom"),
        Cause.makeDieReason({ defect: true }),
        Cause.makeInterruptReason(0),
        Cause.makeInterruptReason()
      ])
      const decoded = roundtrip(causeSchema, cause)
      assert.deepStrictEqual(decoded.reasons.map((reason) => reason._tag), ["Fail", "Die", "Interrupt", "Interrupt"])
      assert.strictEqual((decoded.reasons[2] as Cause.Interrupt).fiberId, 0)
      assert.strictEqual((decoded.reasons[3] as Cause.Interrupt).fiberId, undefined)

      const reason = roundtrip(
        Schema.CauseReason(Schema.String, Schema.Unknown),
        Cause.makeFailReason("failure")
      )
      assert.strictEqual(reason._tag, "Fail")

      const exit = roundtrip(Schema.Exit(Schema.Number, Schema.String, Schema.Unknown), Exit.failCause(cause))
      assert.isTrue(Exit.isFailure(exit))
    })

    // An `Exit` layout carries the `Cause` node its failure branch writes,
    // rather than rebuilding one per value. Both branches must still round-trip
    // in fingerprint mode, where the failure branch has no length prefix to
    // resynchronise on, and the shared node must not make the two schemas hash
    // alike.
    it("round-trips both Exit branches in fingerprint mode", () => {
      const ExitSchema = Schema.Exit(Schema.Number, Schema.String, Schema.Unknown)
      const cause = Cause.fromReasons([Cause.makeFailReason("boom"), Cause.makeDieReason({ defect: true })])

      assert.isTrue(Exit.isSuccess(roundtripFingerprint(ExitSchema, Exit.succeed(7))))

      const failure = roundtripFingerprint(ExitSchema, Exit.failCause(cause))
      assert.deepStrictEqual(
        Exit.isFailure(failure) ? failure.cause.reasons.map((reason) => reason._tag) : [],
        ["Fail", "Die"]
      )

      assert.notStrictEqual(
        fingerprintFrame(ExitSchema, Exit.failCause(cause)).fingerprint,
        fingerprintFrame(Schema.Cause(Schema.String, Schema.Unknown), cause).fingerprint
      )
    })
  })

  describe("generic declarations and recursion", () => {
    it("uses declaration codec links for collections, Redacted, Class, and TaggedClass", () => {
      const chunk = roundtrip(Schema.Chunk(Schema.Number), Chunk.make(1, 2, 3))
      assert.deepStrictEqual(Chunk.toReadonlyArray(chunk), [1, 2, 3])

      const map = roundtrip(Schema.HashMap(Schema.String, Schema.Number), HashMap.make(["a", 1], ["b", 2]))
      assert.strictEqual(HashMap.get(map, "a").pipe(Option.getOrUndefined), 1)
      assert.strictEqual(HashMap.get(map, "b").pipe(Option.getOrUndefined), 2)

      const set = roundtrip(Schema.HashSet(Schema.String), HashSet.make("a", "b"))
      assert.isTrue(HashSet.has(set, "a"))
      assert.isTrue(HashSet.has(set, "b"))

      const redacted = roundtrip(Schema.Redacted(Schema.String), Redacted.make("secret"))
      assert.strictEqual(Redacted.value(redacted), "secret")

      class Person extends Schema.Class<Person>("Person")({ name: Schema.String }) {}
      const person = roundtrip(Person, new Person({ name: "Ada" }))
      assert.instanceOf(person, Person)
      assert.strictEqual(person.name, "Ada")

      class Event extends Schema.TaggedClass<Event>()("Event", { value: Schema.Number }) {}
      const event = roundtrip(Event, new Event({ value: 1 }))
      assert.instanceOf(event, Event)
      assert.strictEqual(event._tag, "Event")
      assert.strictEqual(event.value, 1)
    })

    it("compiles and round-trips recursive suspended schemas", () => {
      interface Node {
        readonly value: number
        readonly children: ReadonlyArray<Node>
      }
      let Node: Schema.Codec<Node>
      Node = Schema.Struct({
        value: Schema.Number,
        children: Schema.Array(Schema.suspend(() => Node))
      })
      const value: Node = { value: 1, children: [{ value: 2, children: [] }] }
      assert.deepStrictEqual(roundtrip(Node, value), value)
    })

    it("fails cyclic JSON values with the acyclic value issue", () => {
      const value: Record<string, unknown> = {}
      value.self = value
      assert.match(schemaError(() => encode(Schema.Unknown, value)).message, /acyclic value/)
    })

    it("fails cyclic recursive struct values with the acyclic value issue", () => {
      interface Node {
        readonly value: number
        readonly next?: Node
      }
      let Node: Schema.Codec<Node>
      Node = Schema.Struct({
        value: Schema.Number,
        next: Schema.optionalKey(Schema.suspend(() => Node))
      })
      const value: { value: number; next?: Node } = { value: 1 }
      value.next = value
      assert.match(schemaError(() => encode(Node, value)).message, /acyclic value/)
    })

    it("fails array-mediated cycles with the acyclic value issue", () => {
      interface Node {
        readonly name: string
        readonly children: ReadonlyArray<Node>
      }
      let Node: Schema.Codec<Node>
      Node = Schema.Struct({
        name: Schema.String,
        children: Schema.Array(Schema.suspend(() => Node))
      })
      const node: { name: string; children: Array<Node> } = { name: "root", children: [] }
      node.children.push(node)
      assert.match(schemaError(() => encode(Node, node)).message, /acyclic value/)

      const unknown: Array<unknown> = []
      unknown.push(unknown)
      assert.match(schemaError(() => encode(Schema.Unknown, unknown)).message, /acyclic value/)
    })

    it("accepts shared recursive values that are DAGs rather than cycles", () => {
      interface Node {
        readonly value: number
        readonly children: ReadonlyArray<Node>
      }
      let Node: Schema.Codec<Node>
      Node = Schema.Struct({
        value: Schema.Number,
        children: Schema.Array(Schema.suspend(() => Node))
      })
      const leaf: Node = { value: 2, children: [] }
      const value: Node = { value: 1, children: [leaf, leaf] }

      assert.deepStrictEqual(roundtrip(Node, value), {
        value: 1,
        children: [{ value: 2, children: [] }, { value: 2, children: [] }]
      })
    })

    it("detects cycles in deep paths while allowing shared descendants after unwinding", () => {
      interface Node {
        readonly children: ReadonlyArray<Node>
      }
      const Node: Schema.Codec<Node> = Schema.suspend(() => Schema.Struct({ children: Schema.Array(Node) }))
      const leaf: { children: Array<Node> } = { children: [] }
      let chain: Node = leaf
      for (let i = 0; i < 64; i++) chain = { children: [chain] }
      const value: Node = { children: [chain, chain, leaf] }
      assert.deepStrictEqual(roundtrip(Node, value), value)
      leaf.children.push(value)
      assert.match(schemaError(() => encode(Node, value)).message, /acyclic value/)
    })

    it("rejects non-serializable JSON values without calling them cycles", () => {
      for (const value of [undefined, 1n, Symbol.for("json"), () => 1]) {
        const error = schemaError(() => encode(Schema.Unknown, value))
        assert.match(error.message, /JSON-serializable value/)
        assert.isFalse(error.message.includes("acyclic value"))
      }
    })

    it("runs user encoding links before the binary layer", () => {
      const bytes = encode(Schema.NumberFromString, 123)
      assert.strictEqual(bytes.length, 5)
      assert.strictEqual(roundtrip(Schema.NumberFromString, 123), 123)

      const Before = Schema.Struct({ value: Schema.NumberFromString.pipe(SchemaBinary.fieldId(7)) })
      const After = Schema.Struct({ renamed: Schema.NumberFromString.pipe(SchemaBinary.fieldId(7)) })
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(SchemaBinary.toCodec(After))(encode(Before, { value: 123 })),
        { renamed: 123 }
      )
    })

    it.effect("round-trips a yielding transformEffect through SchemaParser Effect APIs", () =>
      Effect.gen(function*() {
        const schema = Schema.String.pipe(
          Schema.decodeTo(
            Schema.Number,
            SchemaTransformation.transformEffect({
              decode: (s) => Effect.yieldNow.pipe(Effect.as(Number(s))),
              encode: (n) => Effect.yieldNow.pipe(Effect.as(String(n)))
            })
          )
        )
        const codec = SchemaBinary.toCodec(schema)
        const bytes = yield* SchemaParser.encodeUnknownEffect(codec)(123)
        assert.strictEqual(yield* SchemaParser.decodeUnknownEffect(codec)(bytes), 123)
      }))

    it("keeps a sound runtime type guard on the derived codec", () => {
      const codec = SchemaBinary.toCodec(Schema.Struct({ name: Schema.String, age: Schema.Number }))
      assert.isTrue(Schema.is(codec)({ name: "Ada", age: 42 }))
      assert.isFalse(Schema.is(codec)({ nope: 1 }))
    })

    it("keeps a sound runtime type guard on recursive derived codecs", () => {
      interface Node {
        readonly value: number
        readonly children: ReadonlyArray<Node>
      }
      let Node: Schema.Codec<Node>
      Node = Schema.Struct({
        value: Schema.Number,
        children: Schema.Array(Schema.suspend(() => Node))
      })
      const codec = SchemaBinary.toCodec(Node)

      assert.isTrue(Schema.is(codec)({ value: 1, children: [] }))
      assert.isFalse(Schema.is(codec)({ nope: 1 }))
      assert.isFalse(Schema.is(Schema.Struct({ inner: codec }))({ inner: { nope: 1 } }))
    })
  })

  describe("parse options", () => {
    it("honors checks and disableChecks", () => {
      const NonNegative = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))
      const bytes = encode(Schema.Number, -1.5)
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(NonNegative))(bytes)).message,
        /greater than or equal to 0/
      )

      const parser = SchemaBinary.parser(NonNegative, { disableChecks: true })
      assert.deepStrictEqual(parser.feedSync(bytes), [-1.5])
      parser.endSync()
    })

    it("honors disableChecks for recursive schemas", () => {
      interface Node {
        readonly value: number
        readonly children: ReadonlyArray<Node>
      }
      let Writer: Schema.Codec<Node>
      Writer = Schema.Struct({
        value: Schema.Number,
        children: Schema.Array(Schema.suspend(() => Writer))
      })
      let Reader: Schema.Codec<Node>
      Reader = Schema.Struct({
        value: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
        children: Schema.Array(Schema.suspend(() => Reader))
      })
      const value: Node = { value: -1.5, children: [] }
      const parser = SchemaBinary.parser(Reader, { disableChecks: true })

      assert.deepStrictEqual(parser.feedSync(encode(Writer, value)), [value])
      parser.endSync()
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader), { disableChecks: true })(encode(Writer, value)),
        value
      )
    })

    it("keeps one-shot index-signature caching within each options call", () => {
      const Key = Schema.String.check(Schema.makeFilter((key: string) => key.startsWith("allowed-")))
      const Writer = Schema.Record(Schema.String, Schema.Number)
      const codec = SchemaBinary.toCodec(Schema.Record(Key, Schema.Number))
      const bytes = encode(Writer, { denied: 1 })

      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), {})
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec, { disableChecks: true })(bytes), { denied: 1 })
    })

    it("honors errors all for missing fields", () => {
      const bytes = encode(Schema.Struct({}), {})
      const Reader = Schema.Struct({ a: Schema.String, b: Schema.Number })
      const error = schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader), { errors: "all" })(bytes))
      assert.strictEqual(error.message.match(/Missing key/g)?.length, 2)
    })

    it("ignores excess-property options at the binary boundary", () => {
      const Writer = Schema.Struct({ extra: Schema.String, known: Schema.Number })
      const Reader = Schema.Struct({ known: Schema.Number })
      const bytes = encode(Writer, { extra: "drop", known: 1 })

      assert.deepStrictEqual(
        Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader), { onExcessProperty: "error" })(bytes),
        { known: 1 }
      )
      assert.deepStrictEqual(
        SchemaBinary.parser(Reader, { onExcessProperty: "error" }).feedSync(bytes),
        [{ known: 1 }]
      )
    })
  })

  describe("layout and data errors", () => {
    it("throws Error while compiling invalid layouts", () => {
      const declaration = Schema.declare((_): _ is { readonly value: string } => true)
      assert.throws(
        () => SchemaBinary.toCodec(declaration),
        /Binary layout: declaration <anonymous> has no toCodecJson or toCodec/
      )
      assert.throws(
        () =>
          SchemaBinary.toCodec(Schema.Union([
            Schema.Struct({ a: Schema.String }),
            Schema.Struct({ b: Schema.Number })
          ])),
        /union members are not uniquely identifiable/
      )
      assert.throws(
        () =>
          SchemaBinary.toCodec(Schema.Struct({
            a: Schema.String.pipe(SchemaBinary.fieldId(1)),
            b: Schema.String.pipe(SchemaBinary.fieldId(1))
          })),
        /Binary layout field id collision: 1/
      )
      assert.throws(
        () =>
          SchemaBinary.toCodec(Schema.Struct({
            hashed: Schema.String,
            explicit: Schema.String.pipe(SchemaBinary.fieldId(1836165160))
          })),
        /Binary layout field id collision: 1836165160 \(hashed, explicit\)/
      )
      assert.throws(
        () =>
          SchemaBinary.toCodec(Schema.Union([
            Schema.Literal("a"),
            Schema.UniqueSymbol(Symbol.for("SchemaBinary/symbol"))
          ])),
        /union members are not uniquely identifiable/
      )
      assert.throws(
        () => SchemaBinary.toCodec(Schema.Struct({ [Symbol.for("SchemaBinary/key")]: Schema.String })),
        /symbol property names are illegal/
      )
      assert.throws(
        () =>
          SchemaBinary.toCodec(Schema.Union([
            Schema.Struct({ _tag: Schema.Literal("1a0a49t3mq") }),
            Schema.Struct({ _tag: Schema.Literal("m7r4q02dm7") })
          ])),
        /Binary layout sentinel collision: 3370793117/
      )
      assert.throws(
        () =>
          SchemaBinary.toCodec(Schema.Union([
            Schema.Struct({ _tag: Schema.UniqueSymbol(Symbol("local")) })
          ])),
        /unregistered unique symbol/
      )
      assert.throws(
        () => SchemaBinary.toCodec(Schema.Union([Schema.Date, Schema.DateTimeUtc])),
        /union members are not uniquely identifiable/
      )
    })

    it("reports the issue and path for binary failures", () => {
      const codec = SchemaBinary.toCodec(Schema.Tuple([Schema.Boolean]))
      const bytes = Schema.encodeSync(codec)([true]).slice()
      bytes[bytes.length - 1] = 2
      const error = schemaError(() => Schema.decodeUnknownSync(codec)(bytes))
      assert.strictEqual(error.message, "Expected bool\n  at [0]")
    })

    it.effect("preserves the SchemaParser Issue and Schema SchemaError surfaces", () =>
      Effect.gen(function*() {
        const codec = SchemaBinary.toCodec(Schema.Boolean)
        const bytes = Uint8Array.of(2, 0x20, 2)
        const issue = yield* SchemaParser.decodeUnknownEffect(codec)(bytes).pipe(Effect.flip)
        assert.isTrue(SchemaIssue.isIssue(issue))
        const error = yield* Schema.decodeUnknownEffect(codec)(bytes).pipe(Effect.flip)
        assert.isTrue(Schema.isSchemaError(error))
      }))

    it("reports a missing fixed tuple slot as MissingKey", () => {
      const emptyTuple = encode(Schema.Tuple([]), [])
      const error = schemaError(() =>
        Schema.decodeUnknownSync(SchemaBinary.toCodec(Schema.Tuple([Schema.String])))(emptyTuple)
      )
      assert.match(error.message, /Missing key/)
    })

    it("rejects malformed lengths and text", () => {
      const string = SchemaBinary.toCodec(Schema.String)
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(string)(Uint8Array.of(0))).message,
        /nonzero frame length/
      )
      assert.match(
        schemaError(() =>
          Schema.decodeUnknownSync(string)(Uint8Array.of(0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10))
        ).message,
        /safe integer length/
      )
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(string)(Uint8Array.of(2, 0x20, 0xFF))).message,
        /utf-8/
      )
      assert.match(
        schemaError(() =>
          Schema.decodeUnknownSync(SchemaBinary.toCodec(Schema.Date))(Uint8Array.of(8, 0x20, 0, 0, 0, 0, 0, 0, 0))
        ).message,
        /int64/
      )
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Schema.Null))(Uint8Array.of(2, 0x20, 0)))
          .message,
        /empty/
      )
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Schema.Unknown))(Uint8Array.of(2, 0x20, 0x7B)))
          .message,
        /json/
      )
    })

    it("rejects invalid native tags and payload shapes", () => {
      const rejects = <A, I>(schema: Schema.Codec<A, I>, bytes: Uint8Array, expected: RegExp) => {
        assert.match(schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(schema))(bytes)).message, expected)
      }
      rejects(Schema.Duration, Uint8Array.of(2, 0x20, 3), /duration/)
      rejects(Schema.Option(Schema.String), Uint8Array.of(2, 0x20, 2), /bool/)
      rejects(Schema.Option(Schema.String), Uint8Array.of(3, 0x20, 0, 0), /empty/)
      rejects(Schema.Result(Schema.String, Schema.String), Uint8Array.of(2, 0x20, 2), /bool/)
      rejects(Schema.Exit(Schema.String, Schema.String, Schema.Unknown), Uint8Array.of(2, 0x20, 2), /bool/)
      rejects(Schema.DateTimeZoned, Uint8Array.of(10, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 2), /time zone/)
      rejects(Schema.DateTimeZoned, Uint8Array.of(10, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0), /time zone/)
    })

    it("rejects attacker-sized zero-width array counts", () => {
      const codec = SchemaBinary.toCodec(Schema.Array(Schema.Null))
      const bytes = Uint8Array.of(6, 0x20, 0x80, 0x80, 0x80, 0x80, 0x10)
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(codec)(bytes)).message,
        /array count within allocation limit/
      )
    })

    it("round-trips zero-width arrays across the allocation slack boundary", () => {
      const verify = <A, I>(schema: Schema.Codec<A, I>, value: A) => {
        const codec = SchemaBinary.toCodec(Schema.Array(schema))
        for (const count of [1_048_576, 1_048_577]) {
          const bytes = Schema.encodeUnknownSync(codec)(new Array<A>(count).fill(value))
          assert.strictEqual(bytes.length, 5)
          const decoded = Schema.decodeUnknownSync(codec)(bytes)
          assert.strictEqual(decoded.length, count)
          assert.strictEqual(decoded[0], value)
          assert.strictEqual(decoded[count - 1], value)
        }
      }

      verify(Schema.Null, null)
      verify(Schema.Undefined, undefined)
    })

    it("rejects duplicate struct field ids and extra keys", () => {
      const struct = Schema.Struct({ value: Schema.String })
      const encodedStruct = encode(struct, { value: "x" })
      const field = encodedStruct.slice(2)
      const duplicateField = concat(Uint8Array.of(1 + field.length * 2, 0x20), field, field)
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(struct))(duplicateField)).message,
        /unique field ids/
      )

      const record = Schema.Record(Schema.String, Schema.Number)
      const encodedRecord = encode(record, { a: 1 })
      const pair = encodedRecord.slice(4)
      const duplicateKey = concat(Uint8Array.of(3 + pair.length * 2, 0x20, 0, pair.length * 2), pair, pair)
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(record))(duplicateKey)).message,
        /unique extra keys/
      )
    })

    it("rejects declared field names in the extra-key map", () => {
      const Declared = Schema.Struct({
        id: Schema.String,
        note: Schema.optionalKey(Schema.String)
      })
      const Reader = Schema.StructWithRest(
        Declared,
        [Schema.Record(Schema.String, Schema.Number)]
      )
      const extras = Schema.Record(Schema.String, Schema.Number)
      const body = (frame: Uint8Array): Uint8Array => {
        let offset = 0
        while ((frame[offset] & 0x80) !== 0) offset++
        assert.strictEqual(frame[++offset], 0x20)
        return frame.subarray(offset + 1)
      }
      const collide = (key: "id" | "note") => {
        const bytes = concat(body(encode(Declared, { id: "ok" })), body(encode(extras, { [key]: 7 })))
        return concat(Uint8Array.from([...uvarint(bytes.length + 1), 0x20]), bytes)
      }

      for (const key of ["id", "note"] as const) {
        assert.match(
          schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader))(collide(key))).message,
          /declared field/
        )
      }
    })

    it("rejects a duplicate field id after an unknown union decodes as absent", () => {
      const A = Schema.Struct({ _tag: Schema.Literal("A") })
      const B = Schema.Struct({ _tag: Schema.Literal("B"), value: Schema.String })
      const Writer = Schema.Struct({ event: Schema.optionalKey(Schema.Union([A, B])) })
      const Reader = Schema.Struct({ event: Schema.optionalKey(Schema.Union([A])) })
      const encoded = encode(Writer, { event: { _tag: "B", value: "new" } })
      const field = encoded.slice(2)
      const duplicateField = concat(Uint8Array.of(1 + field.length * 2, 0x20), field, field)

      assert.match(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Reader))(duplicateField)).message,
        /unique field ids/
      )
    })

    it("does not satisfy wide-field presence from the extra-key map", () => {
      const fields: Record<string, typeof Schema.String> = {}
      const extras: Record<string, string> = {}
      for (let i = 0; i < 34; i++) {
        fields[`field${i}`] = Schema.String
        extras[`extra${i}`] = `value${i}`
      }
      const record = Schema.Record(Schema.String, Schema.String)
      const struct = Schema.StructWithRest(Schema.Struct(fields), [record])
      const error = schemaError(() =>
        Schema.decodeUnknownSync(SchemaBinary.toCodec(struct), { errors: "all" })(encode(record, extras))
      )

      assert.strictEqual(error.message.match(/Missing key/g)?.length, 34)
    })

    it("validates literals instead of leaning on the schema pass", () => {
      const Tagged = Schema.Struct({ kind: Schema.Literal("ok") })
      const Loose = Schema.Struct({ kind: Schema.String })
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Tagged))(encode(Loose, { kind: "nope" })))
          .message,
        /"ok"/
      )
      assert.match(schemaError(() => encode(Tagged, { kind: "nope" } as never)).message, /"ok"/)

      const Level = Schema.Struct({ kind: Schema.Literals(["info", "warning"]) })
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(SchemaBinary.toCodec(Level))(encode(Loose, { kind: "warning" })),
        { kind: "warning" }
      )
      assert.match(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Level))(encode(Loose, { kind: "debug" })))
          .message,
        /"info" \| "warning"/
      )
    })

    it("rejects a Date outside the representable range", () => {
      const codec = SchemaBinary.toCodec(Schema.Date)
      const bytes = Schema.encodeUnknownSync(codec)(new Date(0))
      bytes.set(Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0x7F), bytes.length - 8)
      assert.match(schemaError(() => Schema.decodeUnknownSync(codec)(bytes)).message, /a valid Date/)
    })

    it("fails Never values and unregistered symbols through SchemaError", () => {
      assert.isTrue(Schema.isSchemaError(schemaError(() => encode(Schema.Never, undefined))))
      assert.isTrue(
        Schema.isSchemaError(
          schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Schema.Never))(Uint8Array.of(1, 0x20)))
        )
      )
      assert.match(schemaError(() => encode(Schema.Symbol, Symbol("local"))).message, /registered symbol/)
    })
  })

  describe("fingerprint mode", () => {
    const Person = Schema.Struct({
      name: Schema.String,
      age: Schema.Number.check(Schema.isInt()),
      active: Schema.Boolean,
      nickname: Schema.optional(Schema.String)
    })
    const person = { name: "Ada", age: 36, active: true }

    it("writes a fingerprint envelope, a presence bitmap, and no field ids", () => {
      // length | envelope 0x21 | fingerprint | bitmap | age varint | name | active
      assert.deepStrictEqual([...encodeFingerprint(Person, person)], [
        16,
        0x21,
        184,
        213,
        85,
        38,
        67,
        231,
        116,
        53,
        0,
        72,
        3,
        65,
        100,
        97,
        1
      ])
      // the same frame with the optional field present: its bit is set and it
      // moves ahead of `age`, which is where its wire id sorts it
      assert.deepStrictEqual([...encodeFingerprint(Person, { ...person, nickname: "A" })], [
        19,
        0x21,
        184,
        213,
        85,
        38,
        67,
        231,
        116,
        53,
        1,
        2,
        1,
        65,
        72,
        3,
        65,
        100,
        97,
        1
      ])
    })

    it("leaves the default mode untouched", () => {
      const expected = [...encode(Person, person)]
      assert.deepStrictEqual(expected[1], 0x20)
      assert.deepStrictEqual([...Schema.encodeUnknownSync(SchemaBinary.toCodec(Person, {}))(person)], expected)
      assert.deepStrictEqual(
        [...Schema.encodeUnknownSync(SchemaBinary.toCodec(Person, { fingerprint: false }))(person)],
        expected
      )
    })

    it("addresses union members by canonical position", () => {
      const Click = Schema.Struct({ _tag: Schema.Literal("click"), x: Schema.Number.check(Schema.isInt()) })
      const Key = Schema.Struct({ _tag: Schema.Literal("key"), code: Schema.String })
      const Event = Schema.Union([Click, Key])
      assert.deepStrictEqual([...encodeFingerprint(Event, { _tag: "click", x: 3 })], [
        11,
        0x21,
        237,
        163,
        78,
        151,
        96,
        43,
        76,
        0,
        0,
        6
      ])
      const key = { _tag: "key", code: "Esc" } as const
      const keyFrame = [...encodeFingerprint(Event, key)]
      assert.deepStrictEqual(keyFrame, [14, 0x21, 237, 163, 78, 151, 96, 43, 76, 0, 1, 3, 69, 115, 99])
      // declaration order never reaches the wire
      assert.deepStrictEqual([...encodeFingerprint(Schema.Union([Key, Click]), key)], keyFrame)
      assert.deepStrictEqual(roundtripFingerprint(Event, key), key)
    })

    it("counts the extra-key map instead of reserving field zero", () => {
      const schema = Schema.Record(Schema.String, Schema.Number)
      assert.deepStrictEqual([...encodeFingerprint(schema, { b: 2, a: 1 })], [
        16,
        0x21,
        189,
        249,
        115,
        23,
        65,
        225,
        229,
        6,
        2,
        9,
        97,
        2,
        9,
        98,
        4
      ])
      assert.deepStrictEqual(roundtripFingerprint(schema, { z: 1, a: 2 }), { z: 1, a: 2 })
      assert.deepStrictEqual(roundtripFingerprint(schema, {}), {})
    })

    it("keeps the default tuple and array layout", () => {
      assert.deepStrictEqual([...encodeFingerprint(Schema.Tuple([Schema.Boolean, Schema.String]), [true, "x"])], [
        12,
        0x21,
        3,
        44,
        71,
        25,
        31,
        66,
        141,
        82,
        1,
        1,
        120
      ])
      assert.deepStrictEqual([...encodeFingerprint(Schema.Array(Schema.Number.check(Schema.isInt())), [1, -2, 3])], [
        13,
        0x21,
        206,
        94,
        13,
        113,
        158,
        175,
        76,
        32,
        3,
        2,
        5,
        6
      ])
    })

    it("inlines fixed-size and zero-width leaves", () => {
      const schema = Schema.Struct({
        nothing: Schema.Null,
        flag: Schema.Boolean,
        missing: Schema.Undefined,
        when: Schema.Date,
        count: Schema.Number.check(Schema.isInt()),
        label: Schema.String
      })
      const value = { nothing: null, flag: true, missing: undefined, when: new Date(1000), count: -7, label: "hi" }
      // 1 envelope + 8 fingerprint + 1 varint + 8 int64 + 3 string + 1 bool
      assert.strictEqual(encodeFingerprint(schema, value).length, 23)
      assert.deepStrictEqual(roundtripFingerprint(schema, value), value)
    })

    it("spans a presence bitmap across several bytes", () => {
      const schema = Schema.Struct({
        a: Schema.optional(Schema.Number),
        b: Schema.optional(Schema.Number),
        c: Schema.optional(Schema.Number),
        d: Schema.optional(Schema.Number),
        e: Schema.optional(Schema.Number),
        f: Schema.optional(Schema.Number),
        g: Schema.optional(Schema.Number),
        h: Schema.optional(Schema.Number),
        i: Schema.optional(Schema.Number),
        j: Schema.optional(Schema.Number)
      })
      assert.deepStrictEqual(roundtripFingerprint(schema, {}), {})
      assert.deepStrictEqual(roundtripFingerprint(schema, { a: 1, j: 2 }), { a: 1, j: 2 })
      const full = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9, j: 10 }
      assert.deepStrictEqual(roundtripFingerprint(schema, full), full)
    })

    it("round-trips native declarations, recursion, and mixed unions", () => {
      const natives = Schema.Struct({
        option: Schema.Option(Schema.String),
        result: Schema.Result(Schema.Number, Schema.String),
        big: Schema.BigInt,
        bytes: Schema.Uint8Array,
        duration: Schema.Duration,
        decimal: Schema.BigDecimal
      })
      const nativeValue = {
        option: Option.some("x"),
        result: Result.fail("boom"),
        big: 2n ** 70n,
        bytes: new Uint8Array([1, 2, 3]),
        duration: Duration.nanos(1_500_000_000n),
        decimal: BigDecimal.make(123n, 2)
      }
      const natived = roundtripFingerprint(natives, nativeValue)
      assert.deepStrictEqual(natived.option, nativeValue.option)
      assert.deepStrictEqual(natived.result, nativeValue.result)
      assert.strictEqual(natived.big, nativeValue.big)
      assert.deepStrictEqual([...natived.bytes], [1, 2, 3])
      assert.strictEqual(Duration.toNanosUnsafe(natived.duration), 1_500_000_000n)
      assert.strictEqual(natived.decimal.value, 123n)
      assert.strictEqual(natived.decimal.scale, 2)

      interface Tree {
        readonly value: number
        readonly children: ReadonlyArray<Tree>
      }
      const Tree: Schema.Codec<Tree> = Schema.Struct({
        value: Schema.Number,
        children: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => Tree))
      })
      const tree = { value: 1, children: [{ value: 2, children: [] }, { value: 3, children: [] }] }
      assert.deepStrictEqual(roundtripFingerprint(Tree, tree), tree)

      const mixed = Schema.Union([Schema.String, Schema.Number, Schema.Struct({ n: Schema.Boolean })])
      assert.deepStrictEqual(roundtripFingerprint(mixed, "x"), "x")
      assert.deepStrictEqual(roundtripFingerprint(mixed, 1.5), 1.5)
      assert.deepStrictEqual(roundtripFingerprint(mixed, { n: true }), { n: true })
    })
  })

  describe("layout fingerprint", () => {
    interface Tree {
      readonly value: number
      readonly children: ReadonlyArray<Tree>
    }
    const makeTree = (): Schema.Codec<Tree> => {
      const self: Schema.Codec<Tree> = Schema.Struct({
        value: Schema.Number,
        children: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => self))
      })
      return self
    }

    const base = Schema.Struct({ name: Schema.String, age: Schema.Number })
    const value = { name: "a", age: 1 }
    const baseline = fingerprintOf(base, value)

    it("ignores schema changes that do not reach the wire", () => {
      assert.strictEqual(
        fingerprintOf(
          Schema.Struct({
            name: Schema.String.check(Schema.isMinLength(1)).annotate({ description: "the name" }),
            age: Schema.Number
          }),
          value
        ),
        baseline
      )
      // property declaration order: encode sorts by wire id
      assert.strictEqual(fingerprintOf(Schema.Struct({ age: Schema.Number, name: Schema.String }), value), baseline)
      // a decoded-side transformation leaves the encoded layout alone
      assert.strictEqual(
        fingerprintOf(
          Schema.Struct({ name: Schema.String, age: Schema.Number.pipe(Schema.decodeTo(Schema.Number)) }),
          value
        ),
        baseline
      )
    })

    it("does not depend on the order a literal union declares its members", () => {
      assert.strictEqual(
        fingerprintOf(Schema.Literals(["a", "b", "c"]), "a"),
        fingerprintOf(Schema.Literals(["c", "a", "b"]), "a")
      )
      assert.notStrictEqual(
        fingerprintOf(Schema.Literals(["a", "b"]), "a"),
        fingerprintOf(Schema.Literals(["a", "c"]), "a")
      )
      assert.notStrictEqual(fingerprintOf(Schema.Literal("a"), "a"), fingerprintOf(Schema.String, "a"))
    })

    it("does not depend on whether an acyclic sub-schema is shared or repeated", () => {
      const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number })
      const pair = { a: { x: 1, y: 2 }, b: { x: 3, y: 4 } }
      const shared = fingerprintOf(Schema.Struct({ a: Point, b: Point }), pair)
      const repeated = fingerprintOf(
        Schema.Struct({
          a: Schema.Struct({ x: Schema.Number, y: Schema.Number }),
          b: Schema.Struct({ x: Schema.Number, y: Schema.Number })
        }),
        pair
      )
      assert.strictEqual(shared, repeated)

      const leaf = { value: 1, children: [] }
      assert.strictEqual(fingerprintOf(makeTree(), leaf), fingerprintOf(makeTree(), leaf))
      // one recursive node reached from two fields, versus two of them. Both
      // sides have the same cycle structure, which is the only recursive case
      // the hash canonicalises; see the factoring test below for the limit.
      const both = { left: leaf, right: leaf }
      const one = makeTree()
      assert.strictEqual(
        fingerprintOf(Schema.Struct({ left: one, right: one }), both),
        fingerprintOf(Schema.Struct({ left: makeTree(), right: makeTree() }), both)
      )
    })

    it("hashes the layout graph, so re-factoring a recursive schema moves it", () => {
      // Three finite graphs denoting the same infinite wire shape: the cycle
      // itself, the cycle behind one non-recursive alias, and a two-node
      // mutual recursion of the same shape.
      const direct = makeTree()
      const aliased = Schema.Struct({
        value: Schema.Number,
        children: Schema.Array(makeTree())
      }) as unknown as Schema.Codec<Tree>
      const mutualA: Schema.Codec<Tree> = Schema.Struct({
        value: Schema.Number,
        children: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => mutualB))
      })
      const mutualB: Schema.Codec<Tree> = Schema.Struct({
        value: Schema.Number,
        children: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => mutualA))
      })

      const tree = { value: 1, children: [{ value: 2, children: [] }] }
      const frames = [direct, aliased, mutualA].map((schema) => fingerprintFrame(schema, tree))

      // identical bytes on the wire
      assert.strictEqual(new Set(frames.map((frame) => frame.payload)).size, 1)
      // and identical in the tolerant default mode, in both directions
      const directDefault = SchemaBinary.toCodec(direct)
      const aliasedDefault = SchemaBinary.toCodec(aliased)
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(aliasedDefault)(Schema.encodeUnknownSync(directDefault)(tree)),
        tree
      )
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(directDefault)(Schema.encodeUnknownSync(aliasedDefault)(tree)),
        tree
      )

      // but each factoring hashes differently, and they reject each other
      assert.strictEqual(new Set(frames.map((frame) => frame.fingerprint)).size, 3)
      assert.include(
        schemaError(() =>
          Schema.decodeUnknownSync(SchemaBinary.toCodec(aliased, { fingerprint: true }))(
            encodeFingerprint(direct, tree)
          )
        ).message,
        "Expected matching layout fingerprint"
      )
    })

    it("changes whenever the wire layout changes", () => {
      const changed = [
        fingerprintOf(Schema.Struct({ label: Schema.String, age: Schema.Number }), { label: "a", age: 1 }),
        fingerprintOf(
          Schema.Struct({ name: Schema.String, age: Schema.Number, extra: Schema.Boolean }),
          { name: "a", age: 1, extra: true }
        ),
        fingerprintOf(Schema.Struct({ name: Schema.String, age: Schema.optional(Schema.Number) }), value),
        fingerprintOf(Schema.Struct({ name: Schema.String, age: Schema.Number.check(Schema.isInt()) }), value),
        fingerprintOf(
          Schema.Struct({ name: Schema.String.pipe(SchemaBinary.fieldId(1)), age: Schema.Number }),
          value
        ),
        fingerprintOf(Schema.Struct({ name: Schema.String, age: Schema.String }), { name: "a", age: "1" })
      ]
      assert.strictEqual(new Set([baseline, ...changed]).size, changed.length + 1)

      assert.notStrictEqual(
        fingerprintOf(Schema.Tuple([Schema.Number, Schema.Number]), [1, 2]),
        fingerprintOf(Schema.Tuple([Schema.Number, Schema.Number, Schema.Number]), [1, 2, 3])
      )
      assert.notStrictEqual(
        fingerprintOf(Schema.Array(Schema.Number), [1]),
        fingerprintOf(Schema.Tuple([Schema.Number]), [1])
      )
      assert.notStrictEqual(
        fingerprintOf(Schema.Date, new Date(0)),
        fingerprintOf(Schema.DateTimeUtc, DateTime.makeUnsafe(0))
      )

      const A = Schema.Struct({ _tag: Schema.Literal("a"), n: Schema.Number })
      const B = Schema.Struct({ _tag: Schema.Literal("b"), s: Schema.String })
      const C = Schema.Struct({ _tag: Schema.Literal("c"), s: Schema.String })
      const a = { _tag: "a", n: 1 } as const
      assert.strictEqual(fingerprintOf(Schema.Union([A, B]), a), fingerprintOf(Schema.Union([B, A]), a))
      assert.notStrictEqual(fingerprintOf(Schema.Union([A, B]), a), fingerprintOf(Schema.Union([A, B, C]), a))
    })
  })

  describe("fingerprint mode failures", () => {
    const Person = Schema.Struct({ name: Schema.String, age: Schema.Number })
    const person = { name: "Ada", age: 36 }

    it("fails closed when the layout fingerprint differs", () => {
      const frame = encodeFingerprint(Person, person)
      const other = SchemaBinary.toCodec(Schema.Struct({ label: Schema.String, age: Schema.Number }), {
        fingerprint: true
      })
      assert.include(
        schemaError(() => Schema.decodeUnknownSync(other)(frame)).message,
        "Expected matching layout fingerprint"
      )
    })

    it("rejects the other mode's frames in both directions", () => {
      const fingerprintFrame = encodeFingerprint(Person, person)
      const defaultFrame = encode(Person, person)
      assert.include(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Person))(fingerprintFrame)).message,
        "Expected version 2 envelope, flags 0"
      )
      assert.include(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(Person, { fingerprint: true }))(defaultFrame))
          .message,
        "Expected version 2 envelope, flags 1"
      )
    })

    it("rejects truncated and oversized frames", () => {
      const codec = SchemaBinary.toCodec(Person, { fingerprint: true })
      const frame = encodeFingerprint(Person, person)
      // the fingerprint itself does not fit
      const shortFrame = concat(new Uint8Array([5, 0x21]), frame.subarray(2, 6))
      assert.include(
        schemaError(() => Schema.decodeUnknownSync(codec)(shortFrame)).message,
        "Expected complete value"
      )
      assert.include(
        schemaError(() => Schema.decodeUnknownSync(codec)(frame.subarray(0, frame.length - 1))).message,
        "Expected complete value"
      )
      assert.include(
        schemaError(() => Schema.decodeUnknownSync(codec)(concat(frame, new Uint8Array([0])))).message,
        "Expected no leftover bytes"
      )
      const withLeftover = new Uint8Array(frame)
      withLeftover[0] = frame[0] + 1
      assert.include(
        schemaError(() => Schema.decodeUnknownSync(codec)(concat(withLeftover, new Uint8Array([0])))).message,
        "Expected no leftover bytes"
      )
    })

    it("rejects a union position outside the member table", () => {
      const Event = Schema.Union([
        Schema.Struct({ _tag: Schema.Literal("a"), n: Schema.Number }),
        Schema.Struct({ _tag: Schema.Literal("b"), s: Schema.String })
      ])
      const codec = SchemaBinary.toCodec(Event, { fingerprint: true })
      const frame = new Uint8Array(encodeFingerprint(Event, { _tag: "b", s: "x" }))
      // the byte after the envelope and fingerprint is the member position
      frame[10] = 7
      assert.include(
        schemaError(() => Schema.decodeUnknownSync(codec)(frame)).message,
        "Expected known union member"
      )
    })

    it("reports a required field a newer writer left unreadable as missing", () => {
      const schema = Schema.Struct({ reason: Schema.CauseReason(Schema.String, Schema.String) })
      const frame = new Uint8Array(encodeFingerprint(schema, { reason: Cause.makeFailReason("boom") }))
      // the reason payload is length-prefixed; its first byte is the tag
      frame[11] = 9
      const error = schemaError(() =>
        Schema.decodeUnknownSync(SchemaBinary.toCodec(schema, { fingerprint: true }))(frame)
      )
      assert.include(error.message, "reason")
      assert.include(error.message, "Missing key")
    })

    it("rejects duplicate extra keys", () => {
      const schema = Schema.Record(Schema.String, Schema.Number)
      const frame = encodeFingerprint(schema, { a: 1, b: 2 })
      const duplicated = new Uint8Array(frame)
      // rewrite the second key so both pairs claim "a"
      duplicated[duplicated.length - 2] = 97
      assert.include(
        schemaError(() => Schema.decodeUnknownSync(SchemaBinary.toCodec(schema, { fingerprint: true }))(duplicated))
          .message,
        "Expected unique extra keys"
      )
    })
  })

  describe("codec memoization", () => {
    it("memoizes by schema and wire mode", () => {
      const schema = Schema.Struct({ id: Schema.Number, label: Schema.String })

      const codec = SchemaBinary.toCodec(schema)
      assert.strictEqual(SchemaBinary.toCodec(schema), codec)
      assert.strictEqual(SchemaBinary.toCodec(schema, {}), codec)
      assert.strictEqual(SchemaBinary.toCodec(schema, { fingerprint: false }), codec)

      const fingerprintCodec = SchemaBinary.toCodec(schema, { fingerprint: true })
      assert.strictEqual(SchemaBinary.toCodec(schema, { fingerprint: true }), fingerprintCodec)
      assert.notStrictEqual(fingerprintCodec, codec)
    })
  })

  describe("generated regressions", () => {
    const isWellFormedString = (value: string): boolean => {
      for (let index = 0; index < value.length; index++) {
        const code = value.charCodeAt(index)
        if (code >= 0xD800 && code <= 0xDBFF) {
          if (index + 1 >= value.length) return false
          const trailing = value.charCodeAt(++index)
          if (trailing < 0xDC00 || trailing > 0xDFFF) return false
        } else if (code >= 0xDC00 && code <= 0xDFFF) {
          return false
        }
      }
      return true
    }
    const WellFormedString = Schema.String.check(
      Schema.makeFilter(isWellFormedString, { expected: "a well-formed Unicode string" })
    )
    const Event = Schema.Union([
      Schema.Struct({ _tag: Schema.tag("Text"), value: WellFormedString }),
      Schema.Struct({ _tag: Schema.tag("Count"), value: Schema.Number })
    ])
    const Generated = Schema.Struct({
      flag: Schema.Boolean,
      count: Schema.Int,
      ratio: Schema.Number,
      label: WellFormedString,
      bytes: Schema.Uint8Array,
      big: Schema.BigInt,
      optional: Schema.optionalKey(WellFormedString),
      tuple: Schema.Tuple([WellFormedString, Schema.Number, Schema.Boolean]),
      items: Schema.Array(Schema.Struct({ id: Schema.Int, name: WellFormedString })),
      attributes: Schema.Record(
        WellFormedString,
        Schema.Union([WellFormedString, Schema.Number, Schema.Boolean, Schema.Null])
      ),
      event: Event
    })
    it.live.prop(
      "keeps every encoding entry point equivalent for generated nested values",
      { value: Generated },
      ({ value }) =>
        Effect.sync(() => {
          for (const fingerprint of [false, true]) {
            const options = { fingerprint } as const
            const codec = SchemaBinary.toCodec(Generated, options)
            const frame = Schema.encodeUnknownSync(codec)(value)
            const optimizedFrame = SchemaBinary.encodeUnknownSync(Generated, options)(value)
            const statefulFrame = SchemaBinary.encoder(Generated, options).encode(value)

            assert.deepStrictEqual(optimizedFrame, frame)
            assert.deepStrictEqual(statefulFrame, frame)
            assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(frame), value)
            assert.deepStrictEqual(SchemaBinary.parser(Generated, options).feedSync(frame), [value])
          }
        }),
      { arbitrary: { runs: 200 } }
    )

    it.live.prop(
      "parses generated batches across arbitrary chunk boundaries",
      {
        values: Schema.Array(Generated).check(Schema.isMaxLength(20)),
        chunkSizes: Schema.Array(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 }))
        ).check(Schema.isMinLength(1), Schema.isMaxLength(30)),
        fingerprint: Schema.Boolean
      },
      ({ chunkSizes, fingerprint, values }) =>
        Effect.sync(() => {
          const options = fingerprint ? { fingerprint: true } as const : undefined
          const bytes = SchemaBinary.encodeManyUnknownSync(Generated, options)(values)
          const parser = SchemaBinary.parser(Generated, options)
          const decoded: Array<typeof Generated.Type> = []
          let offset = 0
          for (const size of chunkSizes) {
            if (offset >= bytes.length) break
            const end = Math.min(offset + size, bytes.length)
            decoded.push(...parser.feedSync(bytes.subarray(offset, end)))
            offset = end
          }
          if (offset < bytes.length) decoded.push(...parser.feedSync(bytes.subarray(offset)))
          parser.endSync()
          assert.deepStrictEqual(decoded, values)
        }),
      { arbitrary: { runs: 100 } }
    )

    it.live.prop(
      "rejects every generated truncated frame",
      {
        value: Generated,
        offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        fingerprint: Schema.Boolean
      },
      ({ fingerprint, offset, value }) =>
        Effect.sync(() => {
          const options = fingerprint ? { fingerprint: true } as const : undefined
          const bytes = SchemaBinary.encodeUnknownSync(Generated, options)(value)
          const cut = 1 + offset % (bytes.length - 1)
          const parser = SchemaBinary.parser(Generated, options)

          assert.deepStrictEqual(parser.feedSync(bytes.subarray(0, cut)), [])
          assert.match(schemaError(() => parser.endSync()).message, /complete value/)
        }),
      { arbitrary: { runs: 100 } }
    )

    it("owns buffered and decoded bytes independently of caller buffers", () => {
      const schema = Schema.Struct({ label: Schema.String, bytes: Schema.Uint8Array })
      const value = { label: "fragmented", bytes: Uint8Array.of(1, 2, 3, 4) }
      const frame = encode(schema, value)
      const split = Math.floor(frame.length / 2)
      const prefix = frame.slice(0, split)
      const parser = SchemaBinary.parser(schema)

      assert.deepStrictEqual(parser.feedSync(prefix), [])
      prefix.fill(0)
      const [decoded] = parser.feedSync(frame.subarray(split))
      frame.fill(0)

      assert.deepStrictEqual(decoded, value)
      assert.notStrictEqual(decoded.bytes.buffer, frame.buffer)
      parser.endSync()
    })
  })

  describe("record encoding and recursive decoding", () => {
    it("encodes declared and extra record fields through the ordinary schema", () => {
      const schema = Schema.StructWithRest(Schema.Struct({ z: Schema.Number, a: Schema.Number }), [
        Schema.Record(Schema.String, Schema.Number)
      ])
      const input = { z: 1, a: 2, extra: 3 }
      const codec = SchemaBinary.toCodec(schema)
      const bytes = Schema.encodeUnknownSync(codec)(input)
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), input)
      assert.throws(() => Schema.encodeUnknownSync(codec)({ ...input, extra: "wrong" }))
    })

    it("retains first field reads and writes extra values in canonical order", () => {
      const schema = Schema.StructWithRest(Schema.Struct({ n: Schema.Number }), [
        Schema.Record(Schema.String, Schema.Number)
      ])
      const codec = SchemaBinary.toCodec(schema)
      const trace: Array<string> = []
      let reads = 0
      const input = {
        get n() {
          trace.push("n")
          return ++reads
        },
        get z() {
          trace.push("z")
          return 4
        },
        get a() {
          trace.push("a")
          return 3
        }
      }
      const bytes = Schema.encodeUnknownSync(codec)(input).slice()
      assert.deepStrictEqual(trace, ["n", "n", "z", "a"])
      assert.deepStrictEqual(bytes, SchemaBinary.encodeUnknownSync(schema)({ n: 1, z: 4, a: 3 }))
      const encode = Schema.encodeUnknownSync(codec)
      for (const extra of [1, InternalParser.missing, 2]) {
        const input = { n: 1, z: extra, "é": 2, "😀": 3, "10": 4, "2": 5 }
        const expected = extra === InternalParser.missing
          ? { n: 1, "é": 2, "😀": 3, "10": 4, "2": 5 }
          : input
        assert.deepStrictEqual(encode(input).slice(), SchemaBinary.encodeUnknownSync(schema)(expected))
      }
      assert.deepStrictEqual(
        encode({ n: 1, absent: InternalParser.missing }).slice(),
        SchemaBinary.encodeUnknownSync(schema)({ n: 1 })
      )
    })

    it("keeps record slots separate during reentrant encoding and clears them after failure", () => {
      const schema = Schema.StructWithRest(Schema.Struct({ a: Schema.Number, b: Schema.optionalKey(Schema.Number) }), [
        Schema.Record(Schema.String, Schema.Number)
      ])
      const codec = SchemaBinary.toCodec(schema)
      const encode = Schema.encodeUnknownSync(codec)
      const reference = SchemaBinary.encodeUnknownSync(schema)
      let nested: Uint8Array | undefined
      const input = {
        a: 1,
        get b() {
          nested = encode({ a: 10, b: 20, inner: 30 }).slice()
          return 2
        },
        outer: 3
      }
      const outer = encode(input).slice()
      assert.deepStrictEqual(outer, reference({ a: 1, b: 2, outer: 3 }))
      assert.deepStrictEqual(nested, reference({ a: 10, b: 20, inner: 30 }))
      encode({ a: 1, b: 2, outer: 3 })
      const cached = encode({
        a: 1,
        b: 2,
        get outer() {
          nested = encode({ a: 40, different: 50 }).slice()
          return 3
        }
      }).slice()
      assert.deepStrictEqual(cached, reference({ a: 1, b: 2, outer: 3 }))
      assert.deepStrictEqual(nested, reference({ a: 40, different: 50 }))
      assert.throws(() => encode({ a: 1, b: 2, extra: "wrong" }))
      assert.deepStrictEqual(encode({ a: 4 }).slice(), reference({ a: 4 }))
      assert.deepStrictEqual(encode({ a: 5, extra: InternalParser.missing }).slice(), reference({ a: 5 }))
      for (const count of [511, 512, 1024]) {
        const value = { a: 6, ...Object.fromEntries(Array.from({ length: count }, (_, i) => [`extra${i}`, i])) }
        assert.deepStrictEqual(encode(value).slice(), reference(value))
        assert.deepStrictEqual(encode({ a: 7 }).slice(), reference({ a: 7 }))
      }
    })

    it.effect("materializes only the parsed prefix and retains setter mutations without replaying getters", () =>
      Effect.gen(function*() {
        const key = "__binary_encoder_setter__"
        const schema = Schema.StructWithRest(Schema.Struct({ n: Schema.Number }), [
          Schema.Record(Schema.String, Schema.Number)
        ])
        const codec = SchemaBinary.toCodec(schema)
        const ast = SchemaAST.flip(codec.ast)
        const compiled = CompilerRegistry.resolve(ast).decodeEffect
        const ordinary = Interpreter.compile(ast, (child) => CompilerRegistry.resolve(child).parser)
        const run = Effect.fnUntraced(function*(parser: SchemaParser.Parser) {
          let reads = 0
          const seen: Array<unknown> = []
          const input = {
            get n() {
              // oxlint-disable-next-line no-extend-native -- observe the parsed prefix; restored in finally
              Object.defineProperty(Object.prototype, key, {
                configurable: true,
                set() {
                  seen.push({ keys: Object.keys(this), n: this.n })
                  this.n = 99
                  this.injected = 7
                }
              })
              return ++reads
            },
            [key]: 2
          }
          try {
            const bytes = yield* parser(input, {})
            return { bytes: (bytes as Uint8Array).slice(), reads, seen }
          } finally {
            Reflect.deleteProperty(Object.prototype, key)
          }
        })
        const result = yield* run(compiled)
        assert.deepStrictEqual(result, yield* run(ordinary))
        assert.strictEqual(result.reads, 2)
        assert.deepStrictEqual(result.seen, [{ keys: ["n"], n: 1 }])
        assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(result.bytes), { n: 99, injected: 7 })
      }))

    it.effect("preserves declared-field assignments before validation and deletes missing optional fields", () =>
      Effect.gen(function*() {
        const key = "__binary_optional_assignment__"
        const schema = Schema.StructWithRest(
          Schema.Struct({ n: Schema.Number, [key]: Schema.optionalKey(Schema.Number) }),
          [
            Schema.Record(Schema.String, Schema.Number)
          ]
        )
        const ast = SchemaAST.flip(SchemaBinary.toCodec(schema).ast)
        const compiled = CompilerRegistry.resolve(ast).decodeEffect
        const ordinary = Interpreter.compile(ast, (child) => CompilerRegistry.resolve(child).parser)
        const run = Effect.fnUntraced(function*(parser: SchemaParser.Parser, input: object, inject: boolean) {
          const seen: Array<unknown> = []
          if (!inject) {
            // oxlint-disable-next-line no-extend-native -- observe assignment before validation; restored in finally
            Object.defineProperty(Object.prototype, key, {
              configurable: true,
              set(value) {
                seen.push(value)
              }
            })
          }
          // oxlint-disable-next-line no-extend-native -- inject a later optional property; restored in finally
          Object.defineProperty(Object.prototype, "n", {
            configurable: true,
            set(value) {
              Object.defineProperty(this, "n", { value, writable: true, enumerable: true, configurable: true })
              if (inject) {
                Object.defineProperty(this, key, { value: 99, writable: true, enumerable: true, configurable: true })
              }
            }
          })
          try {
            const result = yield* Effect.exit(parser(input, {}))
            return {
              result: Exit.isSuccess(result) ? Exit.succeed((result.value as Uint8Array).slice()) : result,
              seen
            }
          } finally {
            Reflect.deleteProperty(Object.prototype, key)
            Reflect.deleteProperty(Object.prototype, "n")
          }
        })
        for (
          const input of [{ n: 1 }, { n: 1, [key]: 2 }, { n: 1, [key]: "wrong" }, {
            n: 1,
            [key]: InternalParser.missing
          }]
        ) {
          for (const inject of [false, true]) {
            assert.deepStrictEqual(yield* run(compiled, input, inject), yield* run(ordinary, input, inject))
          }
        }
      }))

    it.effect("does not expose retained slots to array setters installed by input getters", () =>
      Effect.gen(function*() {
        const schema = Schema.StructWithRest(Schema.Struct({ n: Schema.Number }), [
          Schema.Record(Schema.String, Schema.Number)
        ])
        const codec = SchemaBinary.toCodec(schema)
        const ast = SchemaAST.flip(codec.ast)
        const compiled = CompilerRegistry.resolve(ast).decodeEffect
        const ordinary = Interpreter.compile(ast, (child) => CompilerRegistry.resolve(child).parser)
        const run = Effect.fnUntraced(function*(parser: SchemaParser.Parser) {
          const length = Array.prototype.length
          let calls = 0
          let reads = 0
          const input = {
            get n() {
              reads++
              // oxlint-disable-next-line no-extend-native -- observe slot writes; restored in finally
              Object.defineProperty(Array.prototype, "0", {
                configurable: true,
                set(value) {
                  if (typeof value === "number") calls++
                  Object.defineProperty(this, "0", { value, writable: true, configurable: true, enumerable: true })
                }
              })
              return 1
            },
            extra: 2
          }
          try {
            const bytes = yield* parser(input, {})
            return { bytes: (bytes as Uint8Array).slice(), calls, reads }
          } finally {
            Reflect.deleteProperty(Array.prototype, "0")
            // oxlint-disable-next-line no-extend-native -- restore the prototype after the test
            Array.prototype.length = length
          }
        })
        assert.deepStrictEqual(yield* run(compiled), yield* run(ordinary))
      }))

    it("decodes records through the ordinary parser and returns independent results", () => {
      const schema = Schema.StructWithRest(Schema.Struct({ z: Schema.Number, a: Schema.Number }), [
        Schema.Record(Schema.String, Schema.Number)
      ])
      const value = { z: 1, a: 2, extra: 3 }
      const bytes = SchemaBinary.encodeUnknownSync(schema)(value)
      const codec = SchemaBinary.toCodec(schema)
      assert.isUndefined(CompilerRegistry.resolve(codec.ast).compiled)
      const decode = Schema.decodeUnknownSync(codec)
      const first = decode(bytes)
      const second = decode(bytes)
      assert.deepStrictEqual(first, value)
      assert.deepStrictEqual(Object.keys(first), ["z", "a", "extra"])
      assert.notStrictEqual(first, second)
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec, { errors: "all" })(bytes), value)
    })

    it("preserves record assignments observed by an inherited extra-key setter", () => {
      const key = "__binary_extra_setter__"
      const schema = Schema.StructWithRest(Schema.Struct({ z: Schema.Number, a: Schema.Number }), [
        Schema.Record(Schema.String, Schema.Number)
      ])
      const codec = SchemaBinary.toCodec(schema)
      const bytes = SchemaBinary.encodeUnknownSync(schema)({ z: 1, a: 2, [key]: 3 })
      const compiled = CompilerRegistry.resolve(codec.ast).decodeEffect
      const ordinary = Interpreter.compile(codec.ast, (child) => CompilerRegistry.resolve(child).parser)
      const run = (parser: SchemaParser.Parser) => {
        const seen: Array<Array<string>> = []
        // oxlint-disable-next-line no-extend-native -- observe raw and parsed assignment order; restored in finally
        Object.defineProperty(Object.prototype, key, {
          configurable: true,
          set(value) {
            seen.push(Object.keys(this))
            Object.defineProperty(this, key, { value, writable: true, enumerable: true, configurable: true })
          }
        })
        try {
          return { result: parser(bytes, {}), seen }
        } finally {
          Reflect.deleteProperty(Object.prototype, key)
        }
      }
      assert.deepStrictEqual(run(compiled), run(ordinary))
      assert.deepStrictEqual(run(compiled).seen, [[], ["z", "a"]])
    })

    it("preserves record setters installed through inherited array indexes while reading keys", () => {
      const extra = "__binary_key_list__"
      const field = "__binary_field_setter__"
      const schema = Schema.StructWithRest(Schema.Struct({ [field]: Schema.Number }), [
        Schema.Record(Schema.String, Schema.Number)
      ])
      const codec = SchemaBinary.toCodec(schema)
      const bytes = SchemaBinary.encodeUnknownSync(schema)({ [field]: 1, [extra]: 2 })
      const compiled = CompilerRegistry.resolve(codec.ast).decodeEffect
      const ordinary = Interpreter.compile(codec.ast, (child) => CompilerRegistry.resolve(child).parser)
      assert.deepStrictEqual(compiled(bytes, { errors: "all" }), ordinary(bytes, {}))
      const run = (parser: SchemaParser.Parser) => {
        let calls = 0
        const length = Array.prototype.length
        // oxlint-disable-next-line no-extend-native -- exercise user code invoked by internal key storage
        Object.defineProperty(Array.prototype, "0", {
          configurable: true,
          set(value) {
            Object.defineProperty(this, "0", { value, writable: true, configurable: true, enumerable: true })
            if (value === extra) {
              // oxlint-disable-next-line no-extend-native -- restored in finally
              Object.defineProperty(Object.prototype, field, {
                configurable: true,
                set(value) {
                  calls++
                  Object.defineProperty(this, field, { value, writable: true, configurable: true, enumerable: true })
                }
              })
            }
          }
        })
        try {
          return { result: parser(bytes, {}), calls }
        } finally {
          Reflect.deleteProperty(Object.prototype, field)
          Reflect.deleteProperty(Array.prototype, "0")
          // oxlint-disable-next-line no-extend-native -- restore the prototype after the test
          Array.prototype.length = length
        }
      }
      assert.deepStrictEqual(run(compiled), run(ordinary))
      assert.strictEqual(run(compiled).calls, 2)
    })

    it.effect("captures revoked record inputs as defects", () =>
      Effect.gen(function*() {
        const codec = SchemaBinary.toCodec(Schema.Record(Schema.String, Schema.Number))
        const { proxy, revoke } = Proxy.revocable({}, {})
        revoke()
        const result = yield* Effect.exit(SchemaParser.encodeUnknownEffect(codec)(proxy))
        assert.isTrue(Exit.isFailure(result))
        if (Exit.isFailure(result)) assert.instanceOf(Cause.squash(result.cause), TypeError)
      }))

    it("preserves NaN payload bits in wide records", () => {
      const fields = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`n${i}`, Schema.Number]))
      const schema = Schema.StructWithRest(Schema.Struct(fields), [Schema.Record(Schema.String, Schema.Number)])
      const codec = SchemaBinary.toCodec(schema)
      const encode = Schema.encodeUnknownSync(codec)
      const decode = Schema.decodeUnknownSync(codec)
      const reference = SchemaBinary.encodeUnknownSync(schema)
      const view = new DataView(new ArrayBuffer(8))
      for (const bits of [0x7ff0000000000001n, 0x7ff8000000000001n, 0xfff0000000000001n, 0xfff80000deadbeefn]) {
        view.setBigUint64(0, bits)
        const n = view.getFloat64(0)
        const input = Object.fromEntries([...Object.keys(fields).map((key) => [key, n]), ["extra", n]])
        const bytes = reference(input)
        assert.deepStrictEqual(encode(input), bytes)
        assert.deepStrictEqual(encode(decode(bytes)), bytes)
      }
    })

    it.effect("matches ordinary record results and complete failures in both directions", () =>
      Effect.gen(function*() {
        for (
          const schema of [
            Schema.Record(Schema.String, Schema.Number),
            Schema.StructWithRest(Schema.Struct({ n: Schema.optionalKey(Schema.Number) }), [
              Schema.Record(Schema.String, Schema.Number)
            ]),
            Schema.StructWithRest(Schema.Struct({ n: Schema.Number }), [Schema.Record(Schema.String, Schema.Number)]),
            Schema.StructWithRest(Schema.Struct({ text: Schema.String }), [Schema.Record(Schema.String, Schema.Number)])
          ]
        ) {
          const codec = SchemaBinary.toCodec(schema)
          for (const ast of [codec.ast, SchemaAST.flip(codec.ast)]) {
            const entry = CompilerRegistry.resolve(ast)
            if (ast === codec.ast) assert.isUndefined(entry.compiled)
            const ordinary = Interpreter.compile(ast, (child) => CompilerRegistry.resolve(child).parser)
            const wire = Schema.StructWithRest(Schema.Struct({ n: Schema.Number, text: Schema.String }), [
              Schema.Record(Schema.String, Schema.Union([Schema.Number, Schema.String]))
            ])
            const frames = [
              SchemaBinary.encodeUnknownSync(Schema.Record(Schema.String, Schema.Number))({ n: 1, extra: 2 }),
              SchemaBinary.encodeUnknownSync(wire)({ n: 1, text: "value", extra: 2 })
            ]
            for (
              const input of [
                null,
                [],
                {},
                { n: 1, extra: 2 },
                { n: "wrong", extra: 2 },
                { text: "value", extra: 2 },
                { n: 1, extra: "wrong" },
                { n: 1, omitted: InternalParser.missing },
                ...frames,
                ...frames.map((bytes) => bytes.subarray(0, bytes.length - 1))
              ]
            ) {
              for (
                const options of [{}, { reportInput: true }, { errors: "all" as const }, {
                  onExcessProperty: "error" as const
                }, { concurrency: 2 }]
              ) {
                assert.deepStrictEqual(
                  yield* Effect.exit(entry.decodeEffect(input, options)),
                  yield* Effect.exit(ordinary(input, options))
                )
              }
            }
          }
        }
      }))

    it("retains record getter order, repeated declared-field validation, and output key order", () => {
      const schema = Schema.StructWithRest(Schema.Struct({ n: Schema.Number }), [
        Schema.Record(Schema.String, Schema.Number)
      ])
      const codec = SchemaBinary.toCodec(schema)
      const ast = SchemaAST.flip(codec.ast)
      const ordinary = Interpreter.compile(ast, (child) => CompilerRegistry.resolve(child).parser)
      const run = (parse: SchemaParser.Parser) => {
        const trace: Array<string> = []
        let n = 0
        const input = new Proxy({
          get n() {
            trace.push("n")
            return ++n
          },
          get extra() {
            trace.push("extra")
            return 3
          }
        }, {
          ownKeys(target) {
            trace.push("keys")
            return Reflect.ownKeys(target)
          }
        })
        const result = parse(input, {})
        return { result, trace }
      }
      assert.deepStrictEqual(run(CompilerRegistry.resolve(ast).decodeEffect), run(ordinary))
      assert.deepStrictEqual(run(CompilerRegistry.resolve(ast).decodeEffect).trace, ["n", "keys", "n", "extra"])
      const value = { n: 1, z: 3, a: 2, ["__proto__"]: 4, constructor: 5 }
      const bytes = Schema.encodeUnknownSync(codec)(value)
      const decode = Schema.decodeUnknownSync(codec)
      const result = decode(bytes)
      assert.deepStrictEqual(result, value)
      assert.strictEqual(Object.keys(result)[0], "n")
      assert.notStrictEqual(result, decode(bytes))
      assert.isFalse(Schema.is(codec)({ n: 1, extra: "wrong" }))
    })

    it("retains record checks and installed child parsers", () => {
      const checked = SchemaBinary.toCodec(Schema.Record(Schema.String, Schema.Number.check(Schema.isGreaterThan(0))))
      assert.throws(() => Schema.encodeUnknownSync(checked)({ a: -1 }))
      const field = Schema.Number.annotate({ title: "record child" })
      const codec = SchemaBinary.toCodec(Schema.Record(Schema.String, field))
      const original = CompilerRegistry.resolve(field.ast).parser
      let calls = 0
      CompilerRegistry.set(field.ast, {
        decodeEffect(input, options) {
          calls++
          return original(input, options)
        }
      })
      const bytes = Schema.encodeUnknownSync(codec)({ a: 1 })
      assert.isAbove(calls, 0)
      calls = 0
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), { a: 1 })
      assert.isAbove(calls, 0)
    })

    it("exposes only the parsed prefix to inherited setters during record encoding", () => {
      const key = "__binary_record_setter__"
      const schema = Schema.StructWithRest(
        Schema.Struct({ first: Schema.Number, [key]: Schema.Number, last: Schema.Number }),
        [Schema.Record(Schema.String, Schema.Number)]
      )
      const codec = SchemaBinary.toCodec(schema)
      const ast = SchemaAST.flip(codec.ast)
      const ordinary = Interpreter.compile(ast, (child) => CompilerRegistry.resolve(child).parser)
      const run = (parser: SchemaParser.Parser) => {
        const seen: Array<Array<string>> = []
        const input = {
          get first() {
            // oxlint-disable-next-line no-extend-native -- observe assignment ordering; restored in finally
            Object.defineProperty(Object.prototype, key, {
              configurable: true,
              set(value) {
                seen.push(Object.keys(this))
                Object.defineProperty(this, key, { value, writable: true, enumerable: true, configurable: true })
              }
            })
            return 1
          },
          [key]: 2,
          last: 3
        }
        try {
          const result = parser(input, {})
          return { result, seen }
        } finally {
          Reflect.deleteProperty(Object.prototype, key)
        }
      }
      assert.deepStrictEqual(run(CompilerRegistry.resolve(ast).decodeEffect), run(ordinary))
      assert.deepStrictEqual(run(CompilerRegistry.resolve(ast).decodeEffect).seen, [["first"]])
    })

    it.effect("matches recursive decoding, malformed frames, ordering, and cycle validation", () =>
      Effect.gen(function*() {
        interface Tree {
          value: number
          children: ReadonlyArray<Tree>
        }
        const tree: Schema.Codec<Tree> = Schema.Struct({
          value: Schema.Number.pipe(SchemaBinary.fieldId(9)),
          children: Schema.Array(Schema.suspend(() => tree)).pipe(SchemaBinary.fieldId(1))
        })
        const value: Tree = { value: 1, children: [{ value: 2, children: [] }, { value: 2, children: [] }] }
        for (const codec of [SchemaBinary.toCodec(tree), SchemaBinary.toCodecStrict(tree)]) {
          const entry = CompilerRegistry.resolve(codec.ast)
          assert.isUndefined(entry.compiled)
          const ordinary = Interpreter.compile(codec.ast, (child) => CompilerRegistry.resolve(child).parser)
          const bytes = Schema.encodeUnknownSync(codec)(value)
          for (
            const input of [
              bytes,
              ...Array.from({ length: bytes.length }, (_, i) => bytes.subarray(0, i)),
              concat(bytes, Uint8Array.of(0)),
              null,
              []
            ]
          ) {
            for (const options of [{}, { reportInput: true }, { errors: "all" as const }, { concurrency: 2 }]) {
              assert.deepStrictEqual(
                yield* Effect.exit(entry.decodeEffect(input, options)),
                yield* Effect.exit(ordinary(input, options))
              )
            }
          }
          const output = Schema.decodeUnknownSync(codec)(bytes)
          assert.deepStrictEqual(Object.keys(output), ["value", "children"])
          assert.deepStrictEqual(Object.keys(output.children[0]), ["value", "children"])
          assert.notStrictEqual(output.children[0], output.children[1])
          assert.notStrictEqual(output.children[0].children, output.children[1].children)
          const cyclic: { value: number; children: Array<Tree> } = { value: 1, children: [] }
          cyclic.children.push(cyclic)
          assert.isFalse(Schema.is(codec)(cyclic))
          assert.throws(() => Schema.encodeUnknownSync(codec)(cyclic))
          assert.throws(() => Schema.decodeUnknownSync(Schema.toType(codec))(cyclic))
        }
      }))

    it("does not skip recursive callbacks and does not leak reader plans to later decodes", () => {
      interface Tree {
        value: number
        children: ReadonlyArray<Tree>
      }
      let calls = 0
      const tree: Schema.Codec<Tree> = Schema.Struct({
        value: Schema.Number.pipe(Schema.decode({
          decode: SchemaGetter.transform((n) => {
            calls++
            return n + 1
          }),
          encode: SchemaGetter.passthrough()
        })),
        children: Schema.Array(Schema.suspend(() => tree))
      })
      const codec = SchemaBinary.toCodec(tree)
      const bytes = Schema.encodeUnknownSync(codec)({ value: 1, children: [{ value: 2, children: [] }] })
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), {
        value: 2,
        children: [{ value: 3, children: [] }]
      })
      assert.strictEqual(calls, 2)
      const plain = SchemaBinary.toCodec(Schema.Struct({ n: Schema.Number }))
      const frame = Schema.encodeUnknownSync(plain)({ n: 4 })
      assert.deepStrictEqual(Schema.decodeUnknownSync(plain)(frame), { n: 4 })
    })

    it("retains inherited array assignments in recursive schemas", () => {
      interface Node {
        numbers: ReadonlyArray<number>
        children: ReadonlyArray<Node>
      }
      const node: Schema.Codec<Node> = Schema.Struct({
        numbers: Schema.Array(Schema.Number),
        children: Schema.Array(Schema.suspend(() => node))
      })
      const codec = SchemaBinary.toCodec(node)
      const bytes = Schema.encodeUnknownSync(codec)({ numbers: [1], children: [] })
      const compiled = CompilerRegistry.resolve(codec.ast).decodeEffect
      const ordinary = Interpreter.compile(codec.ast, (child) => CompilerRegistry.resolve(child).parser)
      assert.deepStrictEqual(compiled(bytes, { errors: "all" }), ordinary(bytes, {}))
      const inherited = Object.create(Object.prototype)
      for (const prototype of [Array.prototype, Object.prototype, inherited]) {
        let calls = 0
        const length = Array.prototype.length
        const parent = Object.getPrototypeOf(Array.prototype)
        Object.defineProperty(prototype, "0", {
          configurable: true,
          set(value) {
            if (value === 1) calls++
            Object.defineProperty(this, "0", { value, writable: true, configurable: true, enumerable: true })
          }
        })
        const run = (parser: SchemaParser.Parser) => {
          calls = 0
          const result = parser(bytes, {})
          return { result, calls }
        }
        try {
          if (prototype === inherited) Object.setPrototypeOf(Array.prototype, inherited)
          assert.deepStrictEqual(run(compiled), run(ordinary))
        } finally {
          Object.setPrototypeOf(Array.prototype, parent)
          Reflect.deleteProperty(prototype, "0")
          // oxlint-disable-next-line no-extend-native -- restore the array prototype after the test
          Array.prototype.length = length
        }
      }
    })
  })

  describe("struct decoding", () => {
    it.effect("matches ordinary results and complete issues for fields, frames, and parse options", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({
          text: Schema.String.pipe(SchemaBinary.fieldId(9)),
          checked: Schema.Number.check(Schema.isGreaterThan(0)).pipe(SchemaBinary.fieldId(1)),
          converted: Schema.NumberFromString,
          optional: Schema.optionalKey(Schema.String),
          nested: Schema.Struct({ n: Schema.Int }),
          items: Schema.Array(Schema.Int),
          choice: Schema.Union([Schema.String, Schema.Number]),
          bytes: Schema.Uint8Array
        })
        const wire = Schema.Struct({
          ...schema.fields,
          checked: Schema.Number.pipe(SchemaBinary.fieldId(1)),
          converted: Schema.String,
          nested: Schema.Struct({ n: Schema.Number }),
          items: Schema.Array(Schema.Number)
        })
        const input = {
          text: "hello",
          checked: 1,
          converted: "42",
          nested: { n: 1 },
          items: [1],
          choice: "x",
          bytes: Uint8Array.of(1, 2)
        }
        const encode = SchemaBinary.encodeUnknownSync(wire)
        const frame = encode(input)
        const inputs: Array<unknown> = [
          frame,
          encode({ ...input, optional: "present" }),
          encode({ ...input, checked: -1 }),
          encode({ ...input, converted: "wrong" }),
          encode({ ...input, nested: { n: 1.5 } }),
          encode({ ...input, items: [1.5] }),
          ...Array.from({ length: frame.length }, (_, i) => frame.subarray(0, i)),
          concat(frame, Uint8Array.of(0)),
          null,
          [],
          "bytes",
          InternalParser.missing
        ]
        for (const codec of [SchemaBinary.toCodec(schema), SchemaBinary.toCodecStrict(schema)]) {
          const entry = CompilerRegistry.resolve(codec.ast)
          assert.isUndefined(entry.compiled)
          const ordinary = Interpreter.compile(codec.ast, (child) => CompilerRegistry.resolve(child).parser)
          for (const bytes of inputs) {
            for (
              const options of [{}, { reportInput: true }, { disableChecks: true }, { errors: "all" as const }, {
                onExcessProperty: "error" as const
              }, { concurrency: 2 }]
            ) {
              assert.deepStrictEqual(
                yield* Effect.exit(entry.decodeEffect(bytes, options)),
                yield* Effect.exit(ordinary(bytes, options))
              )
            }
          }
        }
      }))

    it("reads all bytes before callbacks and preserves schema order for callbacks and output", () => {
      for (const ids of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) {
        const wire = Schema.Struct({
          first: Schema.Number.pipe(SchemaBinary.fieldId(ids[0])),
          second: Schema.Number.pipe(SchemaBinary.fieldId(ids[1])),
          third: Schema.Number.pipe(SchemaBinary.fieldId(ids[2]))
        })
        const calls: Array<string> = []
        const bytes = SchemaBinary.encodeUnknownSync(wire)({ first: 1, second: 2, third: 3 })
        const plainDecode = Schema.decodeUnknownSync(SchemaBinary.toCodec(wire))
        const plain = plainDecode(bytes)
        assert.deepStrictEqual(Object.keys(plain), ["first", "second", "third"])
        assert.notStrictEqual(plainDecode(bytes), plain)
        const field = (name: string, schema: Schema.Number) =>
          schema.pipe(Schema.decode({
            decode: SchemaGetter.transform((n) => {
              calls.push(name)
              bytes.fill(0)
              return n
            }),
            encode: SchemaGetter.passthrough()
          }))
        const codec = SchemaBinary.toCodec(Schema.Struct({
          first: field("first", wire.fields.first),
          second: field("second", wire.fields.second),
          third: field("third", wire.fields.third)
        }))
        const value = Schema.decodeUnknownSync(codec)(bytes)
        assert.deepStrictEqual(value, { first: 1, second: 2, third: 3 })
        assert.deepStrictEqual(Object.keys(value), ["first", "second", "third"])
        assert.deepStrictEqual(calls, ["first", "second", "third"])
      }
    })

    it("rejects malformed frames before running any field callbacks", () => {
      let calls = 0
      const schema = Schema.Struct({
        n: Schema.Number.pipe(Schema.decode({
          decode: SchemaGetter.transform((n) => {
            calls++
            return n
          }),
          encode: SchemaGetter.passthrough()
        }))
      })
      const codec = SchemaBinary.toCodec(schema)
      const frame = Schema.encodeUnknownSync(codec)({ n: 1 })
      const decode = Schema.decodeUnknownSync(codec)
      for (let i = 0; i < frame.length; i++) assert.throws(() => decode(frame.subarray(0, i)))
      assert.throws(() => decode(concat(frame, Uint8Array.of(0))))
      assert.strictEqual(calls, 0)
    })

    it.effect("keeps asynchronous executions independent and retains the parsed prefix", () =>
      Effect.gen(function*() {
        let prefixCalls = 0
        let count = 0
        const schema = Schema.Struct({
          prefix: Schema.Number.pipe(Schema.decode({
            decode: SchemaGetter.transform((n) => {
              prefixCalls++
              return n
            }),
            encode: SchemaGetter.passthrough()
          })),
          n: Schema.Number.pipe(Schema.decode({
            decode: SchemaGetter.transformEffect(() => Effect.promise(async () => ++count)),
            encode: SchemaGetter.passthrough()
          }))
        })
        const codec = SchemaBinary.toCodec(schema)
        const bytes = Schema.encodeUnknownSync(codec)({ prefix: 1, n: 0 })
        const program = SchemaParser.decodeUnknownEffect(codec)(bytes)
        bytes.fill(0)
        assert.strictEqual(prefixCalls, 1)
        const first = yield* program
        const second = yield* program
        const concurrent = yield* Effect.all([program, program], { concurrency: "unbounded" })
        assert.deepStrictEqual(first, { prefix: 1, n: 1 })
        assert.deepStrictEqual(second, { prefix: 1, n: 2 })
        assert.deepStrictEqual(concurrent.map((value) => value.n).sort(), [3, 4])
        assert.notStrictEqual(first, second)
        assert.strictEqual(prefixCalls, 1)
      }))

    it.effect("preserves suspended failures, defects and optional omission", () =>
      Effect.gen(function*() {
        const defect = new Error("decoder defect")
        const field = Schema.Number.pipe(Schema.decode({
          decode: SchemaGetter.transformEffect((n, options) =>
            Effect.suspend(() =>
              n === -2
                ? Effect.die(defect)
                : n < 0
                ? Effect.fail(new SchemaIssue.InvalidValue({ expected: "positive" }, n, options))
                : Effect.succeed(n)
            )
          ),
          encode: SchemaGetter.passthrough()
        }))
        const schema = Schema.Struct({ prefix: Schema.String, n: field, optional: Schema.optionalKey(Schema.String) })
        const codec = SchemaBinary.toCodec(schema)
        const compiled = CompilerRegistry.resolve(codec.ast).decodeEffect
        const ordinary = Interpreter.compile(codec.ast, (child) => CompilerRegistry.resolve(child).parser)
        const encode = Schema.encodeUnknownSync(codec)
        for (const n of [-2, -1, 1]) {
          const bytes = encode({ prefix: "value", n })
          for (const options of [{}, { reportInput: true }]) {
            assert.deepStrictEqual(
              yield* Effect.exit(compiled(bytes, options)),
              yield* Effect.exit(ordinary(bytes, options))
            )
          }
        }
      }))

    it("keeps registered children, JIT replacement, and projected validation", () => {
      const field = Schema.Number.annotate({ title: "custom decoder" })
      const codec = SchemaBinary.toCodec(Schema.Struct({ n: field }))
      const original = CompilerRegistry.resolve(field.ast).parser
      let calls = 0
      CompilerRegistry.set(field.ast, {
        decodeEffect(input, options) {
          calls++
          return original(input, options)
        }
      })
      const frame = Schema.encodeUnknownSync(codec)({ n: 1 })
      calls = 0
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(frame), { n: 1 })
      assert.strictEqual(calls, 1)
      assert.isFalse(Schema.is(codec)({ n: "wrong" }))
      assert.throws(() => Schema.decodeUnknownSync(Schema.toType(codec))({ n: "wrong" }))
      const entry = CompilerRegistry.resolve(codec.ast)
      const parent = Schema.Struct({ payload: codec })
      SchemaJITCompiler.enable(parent.ast)
      assert.strictEqual(CompilerRegistry.resolve(codec.ast), entry)
      assert.deepStrictEqual(Schema.decodeUnknownSync(parent)({ payload: frame }), { payload: { n: 1 } })
      SchemaJITCompiler.enable(codec.ast)
      assert.notStrictEqual(CompilerRegistry.resolve(codec.ast), entry)
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(frame), { n: 1 })
    })

    it.effect("retains the reported raw input across repeated suspended executions", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({
          prefix: Schema.Number.pipe(Schema.decode({
            decode: SchemaGetter.transformEffect((n) => Effect.suspend(() => Effect.succeed(n))),
            encode: SchemaGetter.passthrough()
          })),
          n: Schema.Number.check(Schema.isGreaterThan(0))
        })
        const codec = SchemaBinary.toCodec(schema)
        const bytes = SchemaBinary.encodeUnknownSync(Schema.Struct({ prefix: Schema.Number, n: Schema.Number }))({
          prefix: 1,
          n: -1
        })
        const ordinary = Interpreter.compile(codec.ast, (child) => CompilerRegistry.resolve(child).parser)
        for (const parser of [CompilerRegistry.resolve(codec.ast).decodeEffect, ordinary]) {
          const program = parser(bytes, { reportInput: true })
          const first = yield* Effect.exit(program)
          assert.isTrue(Exit.isFailure(first))
          if (Exit.isFailure(first)) {
            const issue = Option.getOrThrow(Cause.findErrorOption(first.cause))
            assert.strictEqual(issue._tag, "Composite")
            const input = issue.input as { prefix: number; n: number }
            assert.deepStrictEqual(input, { prefix: 1, n: -1 })
            input.n = 2
            assert.deepStrictEqual(yield* program, { prefix: 1, n: 2 })
          }
        }
      }))

    it("materializes missing inherited getters installed by an earlier callback", () => {
      const key = "__binary_decoder_optional__"
      const schema = Schema.Struct({
        first: Schema.Number.pipe(Schema.decode({
          decode: SchemaGetter.transform((n) => {
            // oxlint-disable-next-line no-extend-native -- exercise observable raw input; restored in finally
            Object.defineProperty(Object.prototype, key, {
              configurable: true,
              get() {
                this.next = 9
                return 7
              },
              set(value) {
                Object.defineProperty(this, key, { value, writable: true, enumerable: true, configurable: true })
              }
            })
            return n
          }),
          encode: SchemaGetter.passthrough()
        })),
        [key]: Schema.optionalKey(Schema.Number),
        next: Schema.Number
      })
      const codec = SchemaBinary.toCodec(schema)
      const frame = Schema.encodeUnknownSync(codec)({ first: 1, next: 2 })
      const ordinary = Interpreter.compile(codec.ast, (child) => CompilerRegistry.resolve(child).parser)
      for (const parser of [CompilerRegistry.resolve(codec.ast).decodeEffect, ordinary]) {
        try {
          assert.deepStrictEqual(parser(frame, {}), Exit.succeed({ first: 1, [key]: 7, next: 9 }))
        } finally {
          Reflect.deleteProperty(Object.prototype, key)
        }
      }
    })

    it("retains ordinary reader assignments when a field has an inherited setter", () => {
      const key = "__binary_decoder_setter__"
      const codec = SchemaBinary.toCodec(Schema.Struct({ [key]: Schema.Number }))
      const frame = Schema.encodeUnknownSync(codec)({ [key]: 1 })
      const ordinary = Interpreter.compile(codec.ast, (child) => CompilerRegistry.resolve(child).parser)
      // oxlint-disable-next-line no-extend-native -- exercise reader assignments; restored in finally
      Object.defineProperty(Object.prototype, key, {
        configurable: true,
        set(value) {
          Object.defineProperty(this, key, { value: value + 1, writable: true, enumerable: true, configurable: true })
        }
      })
      try {
        const compiled = CompilerRegistry.resolve(codec.ast).decodeEffect
        assert.deepStrictEqual(compiled(frame, {}), ordinary(frame, {}))
        assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(frame), { [key]: 3 })
      } finally {
        Reflect.deleteProperty(Object.prototype, key)
      }
    })
  })

  describe("struct encoding", () => {
    it("preserves setters installed by getters, including changes to the parsed prefix", () => {
      const key = "__binary_struct_output_setter__"
      const fields = [
        Schema.Number,
        Schema.optionalKey(Schema.Number),
        Schema.Number.pipe(Schema.decode({
          decode: SchemaGetter.passthrough(),
          encode: SchemaGetter.transform((n) => n + 1)
        }))
      ]
      for (const field of fields) {
        const schema = Schema.Struct({ prefix: Schema.Number, [key]: field, suffix: Schema.Number })
        const ordinary = Schema.encodeUnknownSync(schema)
        const write = SchemaBinary.encodeUnknownSync(Schema.toEncoded(schema))
        const run = (encode: (input: unknown) => Uint8Array) => {
          const trace: Array<string> = []
          try {
            const bytes = encode({
              get prefix() {
                trace.push("prefix")
                return 1
              },
              get [key]() {
                trace.push("field")
                // oxlint-disable-next-line no-extend-native -- temporary observer, restored below
                Object.defineProperty(Object.prototype, key, {
                  configurable: true,
                  set(this: Record<PropertyKey, unknown>, value: number) {
                    trace.push(`setter:${value}`)
                    this.prefix = 99
                    Object.defineProperty(this, key, {
                      value: value + 10,
                      enumerable: true,
                      configurable: true,
                      writable: true
                    })
                  }
                })
                return 2
              },
              get suffix() {
                trace.push("suffix")
                return 3
              }
            })
            return { bytes, trace }
          } finally {
            Reflect.deleteProperty(Object.prototype, key)
          }
        }
        const expected = run((input) => {
          const parsed = ordinary(input)
          Reflect.deleteProperty(Object.prototype, key)
          return write(parsed)
        })
        assert.strictEqual(expected.trace.length, 4)
        for (const codec of [SchemaBinary.toCodec(schema), SchemaBinary.toCodecStrict(schema)]) {
          assert.deepStrictEqual(run(Schema.encodeUnknownSync(codec)), expected)
        }
      }
    })

    it.effect("preserves output assignments after asynchronous parsing resumes", () =>
      Effect.gen(function*() {
        const key = "__binary_async_struct_setter__"
        const schema = Schema.Struct({
          prefix: Schema.Number.pipe(Schema.decode({
            decode: SchemaGetter.passthrough(),
            encode: SchemaGetter.transformEffect((n) => Effect.suspend(() => Effect.succeed(n)))
          })),
          [key]: Schema.Number.pipe(Schema.decode({
            decode: SchemaGetter.passthrough(),
            encode: SchemaGetter.transform((n) => n + 1)
          }))
        })
        const write = SchemaBinary.encodeUnknownSync(Schema.toEncoded(schema))
        const run = Effect.fnUntraced(
          function*(parse: (input: unknown) => Effect.Effect<Uint8Array, SchemaIssue.Issue>) {
            const trace: Array<string> = []
            try {
              const bytes = yield* parse({
                get prefix() {
                  trace.push("prefix")
                  return 1
                },
                get [key]() {
                  trace.push("field")
                  // oxlint-disable-next-line no-extend-native -- temporary observer, restored below
                  Object.defineProperty(Object.prototype, key, {
                    configurable: true,
                    set(value: number) {
                      trace.push(`setter:${value}`)
                      Object.defineProperty(this, key, { value, writable: true, enumerable: true, configurable: true })
                    }
                  })
                  return 2
                }
              })
              return { bytes, trace }
            } finally {
              Reflect.deleteProperty(Object.prototype, key)
            }
          }
        )
        const ordinary = SchemaParser.encodeUnknownEffect(schema)
        const expected = yield* run((input) =>
          Effect.map(ordinary(input), (parsed) => {
            Reflect.deleteProperty(Object.prototype, key)
            return write(parsed)
          })
        )
        assert.deepStrictEqual(expected.trace, ["prefix", "field", "setter:2"])
        for (const codec of [SchemaBinary.toCodec(schema), SchemaBinary.toCodecStrict(schema)]) {
          assert.deepStrictEqual(yield* run(SchemaParser.encodeUnknownEffect(codec)), expected)
        }
      }))

    it.effect("preserves defects thrown by an output setter", () =>
      Effect.gen(function*() {
        const key = "__binary_throwing_struct_setter__"
        const codec = SchemaBinary.toCodec(Schema.Struct({ [key]: Schema.Number }))
        const defect = new Error("output setter failed")
        try {
          const result = yield* Effect.exit(
            SchemaParser.encodeUnknownEffect(codec)({
              get [key]() {
                // oxlint-disable-next-line no-extend-native -- temporary observer, restored below
                Object.defineProperty(Object.prototype, key, {
                  configurable: true,
                  set() {
                    throw defect
                  }
                })
                return 1
              }
            })
          )
          assert.deepStrictEqual(result, Exit.die(defect))
        } finally {
          Reflect.deleteProperty(Object.prototype, key)
        }
      }))

    it.effect("preserves NaN payload bits in retained fields and asynchronous continuations", () =>
      Effect.gen(function*() {
        const delayed = Schema.Number.pipe(Schema.decode({
          decode: SchemaGetter.passthrough(),
          encode: SchemaGetter.transformEffect((n) => Effect.suspend(() => Effect.succeed(n)))
        }))
        const schemas = [
          Schema.Struct({ n: Schema.Number }),
          Schema.Struct({ n: Schema.Number, m: Schema.Number }),
          Schema.Struct({ n: Schema.Number, text: Schema.String }),
          Schema.Struct({ n: Schema.Number, m: Schema.optionalKey(Schema.Number) }),
          Schema.Struct({ n: Schema.Number, m: delayed })
        ]
        const view = new DataView(new ArrayBuffer(8))
        for (const schema of schemas) {
          const encode = SchemaParser.encodeUnknownEffect(SchemaBinary.toCodec(schema))
          const reference = SchemaBinary.encodeUnknownSync(Schema.toType(schema))
          for (const bits of [0x7ff0000000000001n, 0x7ff8000000000001n, 0xfff0000000000001n, 0xfff80000deadbeefn]) {
            view.setBigUint64(0, bits)
            const n = view.getFloat64(0)
            const input = { n, m: n, text: "value" }
            const expected = reference(input)
            if (schema === schemas[0]) {
              assert.strictEqual(
                new DataView(expected.buffer, expected.byteOffset, expected.byteLength).getBigUint64(
                  expected.byteLength - 8,
                  true
                ),
                bits
              )
            }
            const program = encode(input)
            assert.deepStrictEqual(yield* program, expected)
            assert.deepStrictEqual(yield* program, expected)
            const decoded = yield* SchemaParser.decodeUnknownEffect(SchemaBinary.toCodec(schema))(expected)
            assert.deepStrictEqual(reference(decoded), expected)
          }
        }
      }))

    it.effect("composes ordinary field parsers and preserves complete failures", () =>
      Effect.gen(function*() {
        const schema = Schema.Struct({
          optional: Schema.optionalKey(Schema.String),
          omitted: Schema.optionalKey(Schema.Number).pipe(Schema.decode({
            decode: SchemaGetter.passthrough(),
            encode: SchemaGetter.transformOptional((value) => Option.filter(value, (n) => n !== 2))
          })),
          nested: Schema.Struct({ n: Schema.NumberFromString }),
          items: Schema.Array(Schema.Int),
          choice: Schema.Union([Schema.String, Schema.Number]),
          bytes: Schema.Uint8Array,
          symbol: Schema.Symbol
        })
        const valid = {
          nested: { n: 42, extra: true },
          items: [1, 2],
          choice: "text",
          bytes: Uint8Array.of(1, 2),
          symbol: Symbol.for("binary-compiled")
        }
        for (const codec of [SchemaBinary.toCodec(schema), SchemaBinary.toCodecStrict(schema)]) {
          const ast = SchemaAST.flip(codec.ast)
          const entry = CompilerRegistry.resolve(ast)
          const ordinary = Interpreter.compile(ast, (child) => CompilerRegistry.resolve(child).parser)
          for (
            const input of [
              valid,
              { ...valid, optional: "present", omitted: 2 },
              { ...valid, optional: undefined },
              { ...valid, nested: { n: "wrong" } },
              { ...valid, items: [1, 1.5] },
              { ...valid, symbol: Symbol("local") },
              { ...valid, bytes: "wrong", symbol: Symbol("local") }
            ]
          ) {
            for (const options of [{}, { reportInput: true }, { disableChecks: true }, { errors: "all" as const }]) {
              assert.deepStrictEqual(
                yield* Effect.exit(entry.decodeEffect(input, options)),
                yield* Effect.exit(ordinary(input, options))
              )
            }
          }
        }
      }))

    it.effect("keeps asynchronous executions independent without replaying the parsed prefix", () =>
      Effect.gen(function*() {
        let reads = 0
        let count = 0
        const schema = Schema.Struct({
          prefix: Schema.String,
          n: Schema.Number.pipe(Schema.decode({
            decode: SchemaGetter.passthrough(),
            encode: SchemaGetter.transformEffect(() => Effect.promise(async () => ++count))
          }))
        })
        const codec = SchemaBinary.toCodec(schema)
        const program = SchemaParser.encodeUnknownEffect(codec)({
          get prefix() {
            reads++
            return "once"
          },
          n: 0
        })
        assert.strictEqual(reads, 1)
        const first = yield* program
        const saved = first.slice()
        const second = yield* program
        const concurrent = yield* Effect.all([program, program], { concurrency: "unbounded" })
        const decode = Schema.decodeUnknownSync(
          SchemaBinary.toCodec(Schema.Struct({ prefix: Schema.String, n: Schema.Number }))
        )
        assert.deepStrictEqual(decode(first), { prefix: "once", n: 1 })
        assert.deepStrictEqual(decode(second), { prefix: "once", n: 2 })
        assert.deepStrictEqual(concurrent.map((bytes) => decode(bytes).n).sort(), [3, 4])
        assert.deepStrictEqual(first, saved)
        assert.strictEqual(reads, 1)
      }))

    it("delays writing mutable field values until later getters have run", () => {
      const schema = Schema.Struct({
        bytes: Schema.Uint8Array.pipe(SchemaBinary.fieldId(1)),
        n: Schema.Number.pipe(SchemaBinary.fieldId(2))
      })
      const bytes = Uint8Array.of(1)
      const codec = SchemaBinary.toCodec(schema)
      const output = Schema.encodeUnknownSync(codec)({
        bytes,
        get n() {
          bytes[0] = 9
          return 2
        }
      })
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(output), { bytes: Uint8Array.of(9), n: 2 })
    })

    it("keeps the outer error path when JSON serialization invokes another binary operation", () => {
      const inner = Schema.Struct({ inner: Schema.Symbol })
      const innerCodec = SchemaBinary.toCodec(inner)
      const value = { inner: Symbol.for("nested") }
      const frame = Schema.encodeUnknownSync(innerCodec)(value)
      const outer = SchemaBinary.toCodec(Schema.Struct({ payload: Schema.Unknown }))
      for (
        const nested of [
          () => Schema.encodeUnknownSync(innerCodec)(value),
          () => SchemaBinary.encodeUnknownSync(inner)(value),
          () => Schema.decodeUnknownSync(innerCodec)(frame),
          () => SchemaBinary.parser(inner).feedSync(frame)
        ]
      ) {
        const error = schemaError(() =>
          Schema.encodeUnknownSync(outer)({
            payload: {
              toJSON() {
                nested()
                return undefined
              }
            }
          })
        )
        assert.match(error.message, /\["payload"\]/)
      }
    })

    it.effect("preserves failures and defects after an asynchronous field suspends", () =>
      Effect.gen(function*() {
        const defect = new Error("asynchronous field defect")
        const field = Schema.Number.pipe(Schema.decode({
          decode: SchemaGetter.passthrough(),
          encode: SchemaGetter.transformEffect((n, options) =>
            Effect.suspend(() => {
              if (n === -2) return Effect.die(defect)
              if (n < 0) return Effect.fail(new SchemaIssue.InvalidValue({ expected: "nonnegative" }, n, options))
              return Effect.succeed(n)
            })
          )
        }))
        const codec = SchemaBinary.toCodec(Schema.Struct({ prefix: Schema.String, n: field }))
        const ast = SchemaAST.flip(codec.ast)
        const compiled = CompilerRegistry.resolve(ast).decodeEffect
        const ordinary = Interpreter.compile(ast, (child) => CompilerRegistry.resolve(child).parser)
        for (const n of [-2, -1, 1]) {
          const input = { prefix: "read once", n }
          const options = { reportInput: true }
          assert.deepStrictEqual(
            yield* Effect.exit(compiled(input, options)),
            yield* Effect.exit(ordinary(input, options))
          )
        }
      }))

    it.effect("matches interpreted bytes and complete issues for supported fields and fallback options", () =>
      Effect.gen(function*() {
        for (const ids of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) {
          const schema = Schema.Struct({
            text: Schema.String.pipe(SchemaBinary.fieldId(ids[0])),
            n: Schema.Number.pipe(SchemaBinary.fieldId(ids[1])),
            flag: Schema.Boolean.pipe(SchemaBinary.fieldId(ids[2]))
          })
          const codec = SchemaBinary.toCodec(schema)
          const ast = SchemaAST.flip(codec.ast)
          const entry = CompilerRegistry.resolve(ast)
          const ordinary = Interpreter.compile(ast, (child) => CompilerRegistry.resolve(child).parser)
          const options: Array<SchemaAST.ParseOptions> = [
            {},
            { reportInput: true },
            { errors: "all" },
            { onExcessProperty: "error" },
            { concurrency: 2 }
          ]
          for (
            const input of [
              { text: "é😀".repeat(6000), n: Math.PI, flag: true },
              ...[NaN, Infinity, -Infinity, -0, 0.1, Number.MAX_SAFE_INTEGER].map((n) => ({
                text: "",
                n,
                flag: false
              })),
              Object.create({ text: "inherited", n: 1, flag: true }),
              { text: "a", n: 2, flag: true, extra: 1 },
              null,
              [],
              {},
              { text: 1, n: "wrong", flag: false },
              { text: "ok", n: InternalParser.missing, flag: true },
              { text: "ok", n: 1, flag: undefined }
            ]
          ) {
            for (const option of options) {
              const actual = yield* Effect.exit(entry.decodeEffect(input, option))
              const expected = yield* Effect.exit(ordinary(input, option))
              assert.deepStrictEqual(actual, expected)
            }
          }
        }
      }))

    it("preserves getter and proxy access order, reentrancy, and earlier output buffers", () => {
      const nested = SchemaBinary.toCodec(Schema.Struct({ inner: Schema.String }))
      const nestedEncode = Schema.encodeUnknownSync(nested)
      const schema = Schema.Struct({
        first: Schema.String.pipe(SchemaBinary.fieldId(20)),
        second: Schema.Number.pipe(SchemaBinary.fieldId(1))
      })
      const codec = SchemaBinary.toCodec(schema)
      const encode = Schema.encodeUnknownSync(codec)
      const trace: Array<string> = []
      let nestedBytes: Uint8Array | undefined
      const input = new Proxy({
        get first() {
          nestedBytes = nestedEncode({ inner: "nested" })
          return "outer"
        },
        second: 42
      }, {
        has(target, key) {
          trace.push(`has:${String(key)}`)
          return Reflect.has(target, key)
        },
        get(target, key) {
          trace.push(`get:${String(key)}`)
          return Reflect.get(target, key)
        }
      })
      const first = encode(input)
      const saved = first.slice()
      assert.deepStrictEqual(trace, ["has:first", "get:first", "has:second", "get:second"])
      assert.deepStrictEqual(Schema.decodeUnknownSync(nested)(nestedBytes!), { inner: "nested" })
      for (let i = 0; i < 100; i++) encode({ first: "later".repeat(1000), second: i })
      assert.deepStrictEqual(first, saved)
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(first), { first: "outer", second: 42 })
    })

    it("retains values already read when a later getter changes an earlier field", () => {
      const schema = Schema.Struct({
        first: Schema.Number.pipe(SchemaBinary.fieldId(2)),
        second: Schema.Number.pipe(SchemaBinary.fieldId(1))
      })
      const codec = SchemaBinary.toCodec(schema)
      const input = {
        first: 1,
        get second() {
          input.first = 99
          return 2
        }
      }
      const bytes = Schema.encodeUnknownSync(codec)(input)
      assert.strictEqual(input.first, 99)
      assert.deepStrictEqual(bytes, SchemaBinary.encodeUnknownSync(schema)({ first: 1, second: 2 }))
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), { first: 1, second: 2 })
    })

    it("encodes wide structs with reversed identifiers without changing their bytes", () => {
      const schema = Schema.Struct(Object.fromEntries(Array.from({ length: 64 }, (_, i) => [
        `field${i}`,
        Schema.Number.pipe(SchemaBinary.fieldId(64 - i))
      ])))
      const codec = SchemaBinary.toCodec(schema)
      const value = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`field${i}`, i + 0.125]))
      const bytes = Schema.encodeUnknownSync(codec)(value)
      assert.deepStrictEqual(bytes, SchemaBinary.encodeUnknownSync(schema)(value))
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), value)
    })

    it.effect("does not replay earlier fields on failure and preserves getter defects", () =>
      Effect.gen(function*() {
        const codec = SchemaBinary.toCodec(Schema.Struct({
          first: Schema.String.pipe(SchemaBinary.fieldId(2)),
          second: Schema.Number.pipe(SchemaBinary.fieldId(1))
        }))
        let reads = 0
        const parse = SchemaParser.encodeUnknownEffect(codec)
        const failure = yield* Effect.exit(parse({
          get first() {
            reads++
            return "ok"
          },
          second: "wrong"
        }))
        assert.isTrue(Exit.isFailure(failure))
        assert.strictEqual(reads, 1)
        const defect = new Error("getter failed")
        const result = yield* Effect.exit(parse({
          get first() {
            throw defect
          },
          second: 1
        }))
        assert.deepStrictEqual(result, Exit.die(defect))
      }))

    it("retains required own-property rules and projected value validation", () => {
      const schema = Schema.Struct({
        ["__proto__"]: Schema.String.pipe(SchemaBinary.fieldId(1)),
        constructor: Schema.String.pipe(SchemaBinary.fieldId(2)),
        n: Schema.Number.pipe(SchemaBinary.fieldId(3))
      })
      const codec = SchemaBinary.toCodec(schema)
      const value = { ["__proto__"]: "own", constructor: "own", n: 1 }
      assert.deepStrictEqual(roundtrip(schema, value), value)
      assert.throws(() => Schema.encodeUnknownSync(codec)(Object.create(value)))
      assert.isFalse(Schema.is(codec)({ ...value, n: "wrong" }))
      assert.throws(() => Schema.encodeUnknownSync(Schema.toType(codec))({ ...value, n: "wrong" }))
    })

    it("honors a registered field parser installed before the encoder's first use", () => {
      const field = Schema.Number.annotate({ title: "custom scalar encoder" })
      const codec = SchemaBinary.toCodec(Schema.Struct({ n: field }))
      const fallback = CompilerRegistry.resolve(field.ast).parser
      let calls = 0
      CompilerRegistry.set(field.ast, {
        decodeEffect(input, options) {
          calls++
          return fallback(input, options)
        }
      })
      Schema.encodeUnknownSync(codec)({ n: 1 })
      assert.strictEqual(calls, 1)
    })

    it("works without dynamic function construction and supports JIT parent and root installation", () => {
      const original = globalThis.Function
      const schema = Schema.Struct({ n: Schema.Number })
      let codec: SchemaBinary.toCodec<typeof schema>
      try {
        globalThis.Function = (() => {
          throw new Error("dynamic generation blocked")
        }) as any
        codec = SchemaBinary.toCodec(schema)
        const bytes = Schema.encodeUnknownSync(codec)({ n: 1 })
        assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), { n: 1 })
      } finally {
        globalThis.Function = original
      }
      const encoderAst = SchemaAST.flip(codec.ast)
      const parent = Schema.Struct({ payload: codec })
      SchemaJITCompiler.enable(SchemaAST.flip(parent.ast))
      const bytes = Schema.encodeUnknownSync(parent)({ payload: { n: 2 } })
      const entry = CompilerRegistry.resolve(encoderAst)
      assert.isDefined(entry.compiled)
      assert.deepStrictEqual(Schema.decodeUnknownSync(parent)(bytes), { payload: { n: 2 } })
      SchemaJITCompiler.enable(encoderAst)
      assert.notStrictEqual(CompilerRegistry.resolve(encoderAst), entry)
      assert.deepStrictEqual(roundtrip(schema, { n: 3 }), { n: 3 })
    })
  })

  describe("codec validation", () => {
    const Person = Schema.Struct({ name: Schema.String, age: Schema.Number })

    it("matches the direct encoder on the wire and round-trips", () => {
      const codec = SchemaBinary.toCodec(Person)
      const value = { name: "Ada", age: 36 }
      const bytes = Schema.encodeUnknownSync(codec)(value)
      assert.deepStrictEqual(Array.from(bytes), Array.from(SchemaBinary.encoder(Person).encode(value)))
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), value)
    })

    it("rejects invalid input before writing", () => {
      const codec = SchemaBinary.toCodec(Person)
      assert.include(schemaError(() => Schema.encodeUnknownSync(codec)({ name: "Ada", age: "old" })).message, "age")
      assert.include(schemaError(() => Schema.encodeUnknownSync(codec)({ name: "Ada" })).message, "age")
      assert.include(schemaError(() => Schema.encodeUnknownSync(codec)("Ada")).message, "Expected object")
    })

    it("reports ordinary schema errors for invalid leaf values", () => {
      const cases: ReadonlyArray<readonly [Schema.Top, unknown]> = [
        [Schema.String, 1],
        [Schema.Number, "1"],
        [Schema.Boolean, 1],
        [Schema.BigInt, 1],
        [Schema.Symbol, "s"],
        [Schema.Null, 1],
        [Schema.Undefined, 1],
        [Schema.Uint8Array, [1, 2]],
        [Schema.Date, 0],
        [Schema.Array(Schema.String), "ab"],
        [Schema.Struct({ a: Schema.String }), "a"]
      ]
      for (const [schema, value] of cases) {
        const inputSchema = schema as Schema.Codec<unknown>
        assert.strictEqual(
          schemaError(() => SchemaBinary.encodeUnknownSync(inputSchema)(value)).message,
          schemaError(() => Schema.encodeUnknownSync(inputSchema)(value)).message
        )
      }
    })

    it("keeps failure exits on the schema pass when only the success side is exact", () => {
      const ExitSchema = Schema.Exit(
        Schema.Struct({ id: Schema.String }),
        Schema.String,
        Schema.Defect()
      )
      const codec = SchemaBinary.toCodec(ExitSchema as Schema.Codec<unknown, unknown>)
      const exits = [
        Exit.succeed({ id: "user-1" }),
        Exit.fail("nope"),
        Exit.die(new Error("boom")),
        Exit.failCause(Cause.interrupt(7))
      ]
      for (const exit of exits) {
        const bytes = SchemaBinary.encodeUnknownSync(ExitSchema)(exit)
        assert.deepStrictEqual(Array.from(bytes), Array.from(Schema.encodeUnknownSync(codec)(exit)))
        assert.deepStrictEqual(
          Schema.decodeUnknownSync(codec)(bytes.slice()),
          SchemaBinary.parser(ExitSchema).feedSync(bytes.slice())[0]
        )
      }
      const decodedDie = Schema.decodeUnknownSync(codec)(
        SchemaBinary.encodeUnknownSync(ExitSchema)(Exit.die(new Error("boom"))).slice()
      ) as Exit.Exit<unknown, unknown>
      assert.isTrue(Exit.isFailure(decodedDie))
      const reason = (decodedDie as Exit.Failure<unknown, unknown>).cause.reasons[0] as Cause.Die
      assert.instanceOf(reason.defect, Error)
      assert.strictEqual((reason.defect as Error).message, "boom")

      assert.isDefined(schemaError(() => SchemaBinary.encodeUnknownSync(ExitSchema)(Exit.succeed({ id: 42 }))))
      assert.isDefined(schemaError(() => SchemaBinary.encodeUnknownSync(ExitSchema)("not an exit")))

      const excess = Exit.succeed({ id: "ok", extra: true })
      assert.deepStrictEqual(
        Array.from(SchemaBinary.encodeUnknownSync(ExitSchema)(excess)),
        Array.from(Schema.encodeUnknownSync(codec)(excess))
      )
      assert.include(
        schemaError(() => Schema.encodeUnknownSync(codec, { onExcessProperty: "error" })(excess)).message,
        "extra"
      )
      assert.include(
        schemaError(() =>
          SchemaBinary.encodeUnknownSync(
            ExitSchema as Schema.Codec<unknown, unknown>,
            { onExcessProperty: "error" }
          )(excess)
        ).message,
        "extra"
      )
    })

    it("validates inherited discriminators through every encoder", () => {
      const schema = Schema.Union([
        Schema.Struct({ _tag: Schema.Literal("A"), value: Schema.Number }),
        Schema.Struct({ _tag: Schema.Literal("B"), value: Schema.String })
      ])
      const inherited = Object.assign(Object.create({ _tag: "A" }), { value: 1 })
      for (const options of [undefined, { fingerprint: true }]) {
        const encodeCodec = Schema.encodeUnknownSync(SchemaBinary.toCodec(schema, options))
        const expected = Schema.encodeUnknownSync(schema)(inherited)
        assert.deepStrictEqual(encodeCodec(inherited), encodeCodec(expected))
        assert.deepStrictEqual(SchemaBinary.encoder(schema, options).encode(inherited), encodeCodec(expected))
      }
    })

    it("reports excess properties when the call site asks for it", () => {
      const codec = SchemaBinary.toCodec(Person)
      const excess = { name: "Ada", age: 36, extra: true }
      assert.deepStrictEqual(
        Array.from(Schema.encodeUnknownSync(codec)(excess)),
        Array.from(encode(Person, { name: "Ada", age: 36 }))
      )
      assert.include(
        schemaError(() => Schema.encodeUnknownSync(codec, { onExcessProperty: "error" })(excess)).message,
        "extra"
      )
    })

    it("reports excess properties through encodeUnknownSync", () => {
      const excess = { name: "Ada", age: 36, extra: true }
      assert.include(
        schemaError(() => SchemaBinary.encodeUnknownSync(Person, { onExcessProperty: "error" })(excess)).message,
        "extra"
      )
    })

    it("falls back to toCodec when the binary layer cannot prove the schema", () => {
      const NonNegative = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))
      const codec = SchemaBinary.toCodec(NonNegative)
      assert.isTrue(Schema.is(codec)(1))
      assert.isFalse(Schema.is(codec)(-1))
      assert.include(
        schemaError(() => SchemaBinary.encodeUnknownSync(NonNegative)(-1)).message,
        "greater than or equal to 0"
      )
    })
  })

  describe("encodeManyUnknownSync", () => {
    const Person = Schema.Struct({ name: Schema.String, age: Schema.Number })
    const people = [{ name: "Ada", age: 36 }, { name: "Grace", age: 45 }]

    it("writes the same bytes as concatenated single frames", () => {
      const many = SchemaBinary.encodeManyUnknownSync(Person, { fingerprint: true })
      assert.deepStrictEqual(
        Array.from(many(people)),
        Array.from(concat(...people.map((person) => encodeFingerprint(Person, person))))
      )
      assert.deepStrictEqual(SchemaBinary.parser(Person, { fingerprint: true }).feedSync(many(people)), people)
      assert.deepStrictEqual(Array.from(many([])), [])
    })

    it("reports the failing frame and takes the fallback path for checked schemas", () => {
      const many = SchemaBinary.encodeManyUnknownSync(Person)
      assert.include(schemaError(() => many([people[0], { name: "Grace" }])).message, "age")

      const Checked = Schema.Struct({ age: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)) })
      const checked = SchemaBinary.encodeManyUnknownSync(Checked)
      assert.deepStrictEqual(
        Array.from(checked([{ age: 1 }, { age: 2 }])),
        Array.from(concat(encode(Checked, { age: 1 }), encode(Checked, { age: 2 })))
      )
      assert.include(schemaError(() => checked([{ age: -1 }])).message, "greater than or equal to 0")
    })

    it("reports excess properties", () => {
      const excess = { name: "Ada", age: 36, extra: true }
      assert.include(
        schemaError(() =>
          SchemaBinary.encodeManyUnknownSync(Person, { onExcessProperty: "error" })([people[0], excess])
        ).message,
        "extra"
      )
    })
  })

  describe("schemas the binary layer validates on its own", () => {
    // Dictionary mode is available only for schemas the binary layer can fully validate.
    const validatesItself = (schema: Schema.Codec<any, any>): boolean => {
      try {
        SchemaBinary.encoder(schema, { dictionary: true })
        return true
      } catch (error) {
        if (error instanceof Error && error.message.includes("dictionary")) return false
        throw error
      }
    }

    it("keeps the ordinary value schema in projections and representations", () => {
      const Person = Schema.Struct({ age: Schema.Number })
      for (const schema of [Person, Person.annotate({ identifier: "Person" })]) {
        const codec = SchemaBinary.toCodec(schema)
        assert.strictEqual(Schema.toType(codec).ast, schema.ast)
        assert.deepStrictEqual(Schema.toRepresentation(Schema.flip(codec)), Schema.toRepresentation(schema))
      }
    })

    it("validates before writing and reads input getters once", () => {
      const schema = Schema.Struct({ age: Schema.Number })
      const codec = SchemaBinary.toCodec(schema)
      let reads = 0
      const bytes = Schema.encodeUnknownSync(codec)({
        get age() {
          reads++
          return 42
        }
      })
      assert.strictEqual(reads, 1)
      assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), { age: 42 })
      assert.throws(
        () => Schema.encodeUnknownSync(SchemaBinary.toCodec(Schema.Int), { disableChecks: true })(1.5),
        Schema.SchemaError
      )
      assert.throws(() => Schema.encodeUnknownSync(SchemaBinary.toCodec(Schema.Unknown))(() => 1), Schema.SchemaError)
    })

    it("checks the wire-selected union member even after schema validation", () => {
      const schema = Schema.Union([
        Schema.Struct({ tag: Schema.Literal("x"), n: Schema.Number }),
        Schema.Struct({ tag: Schema.Literal("x"), version: Schema.Literal("v"), n: Schema.String })
      ])
      const value = { tag: "x", version: "v", n: "wrong for the first wire variant" }
      assert.isTrue(Schema.is(schema)(value))
      // The writer selects by discriminators, so its chosen member must still validate n.
      for (const fingerprint of [false, true]) {
        const codec = SchemaBinary.toCodec(schema, { fingerprint })
        assert.throws(() => Schema.encodeUnknownSync(codec)(value), Schema.SchemaError, /number/)
      }
    })

    it("rejects cycles in direct encoders too", () => {
      interface Tree {
        readonly children: ReadonlyArray<Tree>
      }
      const tree: Schema.Codec<Tree> = Schema.suspend(() => Schema.Struct({ children: Schema.Array(tree) }))
      const cyclic: { children: Array<Tree> } = { children: [] }
      cyclic.children.push(cyclic)
      for (const encoder of [SchemaBinary.encoder(tree), SchemaBinary.encoder(tree, { dictionary: true })]) {
        assert.throws(() => encoder.encode(cyclic), Schema.SchemaError, /acyclic/)
        assert.throws(() => encoder.encodeMany([cyclic]), Schema.SchemaError, /acyclic/)
      }
    })

    it("rechecks a previously decoded object with Schema.is after mutation", () => {
      const codec = SchemaBinary.toCodec(Schema.Struct({ age: Schema.Number }))
      const bytes = Schema.encodeUnknownSync(codec)({ age: 42 })
      const person: { age: unknown } = Schema.decodeUnknownSync(codec)(bytes)

      person.age = "invalid"
      assert.isFalse(Schema.is(codec)(person))
      assert.isFalse(Schema.is(Schema.toEncoded(Schema.flip(codec)))(person))
    })

    it("covers never, which an inferred schema reaches through an empty array", () => {
      assert.isTrue(validatesItself(Schema.Never))
      const Row = Schema.Struct({ id: Schema.String, tags: Schema.Array(Schema.Never) })
      assert.isTrue(validatesItself(Row))
      const value = { id: "a", tags: [] as ReadonlyArray<never> }
      assert.deepStrictEqual(roundtrip(Row, value), value)
      assert.include(schemaError(() => encode(Row, { id: "a", tags: ["x"] } as any)).message, "never")
      assert.isFalse(Schema.is(SchemaBinary.toCodec(Row))({ id: 1, tags: [] } as any))
    })

    it("covers unknown and any, which the JSON layer already rejects or accepts", () => {
      assert.isTrue(validatesItself(Schema.Unknown))
      assert.isTrue(validatesItself(Schema.Any))
      // A JSON payload can be a string, so an object keyword still needs the pass.
      assert.isFalse(validatesItself(Schema.ObjectKeyword))
      const Row = Schema.Struct({ id: Schema.String, payload: Schema.Unknown })
      assert.isTrue(validatesItself(Row))
      const value = { id: "a", payload: { nested: [1, "two", true, null] } }
      assert.deepStrictEqual(roundtrip(Row, value), value)
      assert.isFalse(Schema.is(SchemaBinary.toCodec(Row))({ id: 1, payload: 1 } as any))
      const cyclic: any = { id: "a", payload: {} }
      cyclic.payload.self = cyclic.payload
      assert.include(schemaError(() => encode(Row, cyclic)).message, "acyclic value")
    })

    it("covers recursion on decode while encode keeps the cycle walk", () => {
      interface TreeType {
        readonly value: string
        readonly children: ReadonlyArray<TreeType>
      }
      const Tree = Schema.Struct({
        value: Schema.String,
        children: Schema.Array(Schema.suspend((): Schema.Codec<TreeType> => Tree as any))
      })
      assert.isTrue(validatesItself(Tree))
      const tree = { value: "root", children: [{ value: "leaf", children: [] }] }
      assert.deepStrictEqual(roundtrip(Tree, tree), tree)
      assert.isFalse(Schema.is(SchemaBinary.toCodec(Tree))({ value: 1, children: [] } as any))
      assert.include(schemaError(() => encode(Tree, { value: "root", children: [1] } as any)).message, "object")
      const cyclic: any = { value: "root", children: [] }
      cyclic.children.push(cyclic)
      assert.include(schemaError(() => encode(Tree, cyclic)).message, "acyclic value")
    })
  })

  describe("connection dictionary", () => {
    const Message = Schema.Struct({
      tag: Schema.String,
      traceId: Schema.String,
      body: Schema.String,
      n: Schema.Number
    })
    const message = (index: number) => ({
      tag: ["Search", "Get", "Delete"][index % 3],
      traceId: "0123456789abcdef0123456789abcdef",
      body: `body ${index}`,
      n: index
    })

    it("round-trips a stream and shrinks repeated strings", () => {
      for (const fingerprint of [false, true]) {
        const options = { dictionary: true, fingerprint } as const
        const encoder = SchemaBinary.encoder(Message, options)
        const parser = SchemaBinary.parser(Message, options)
        const plain = SchemaBinary.encoder(Message, { fingerprint })
        const values = Array.from({ length: 30 }, (_, index) => message(index))
        const decoded: Array<unknown> = []
        const sizes: Array<number> = []
        for (const value of values) {
          const frame = encoder.encode(value)
          sizes.push(frame.length)
          decoded.push(...parser.feedSync(frame))
        }
        assert.deepStrictEqual(decoded, values)
        // The first frame carries every string, so it costs what no dictionary
        // would; later frames reference the ones that came back.
        assert.strictEqual(sizes[0], plain.encode(values[0]).length)
        assert.isBelow(sizes[sizes.length - 1], plain.encode(values[values.length - 1]).length * 0.6)
      }
    })

    it("round-trips arrays of strings across frames", () => {
      const values = [["a", "b"], ["a", "c"], ["a", "a"]]
      const encoder = SchemaBinary.encoder(Schema.Array(Schema.String), { dictionary: true })
      const parser = SchemaBinary.parser(Schema.Array(Schema.String), { dictionary: true })
      const decoded = values.flatMap((value) => parser.feedSync(encoder.encode(value)))
      assert.deepStrictEqual(decoded, values)

      const Message = Schema.Struct({ name: Schema.String, tags: Schema.Array(Schema.String) })
      const messages = [
        { name: "shared", tags: ["a", "b"] },
        { name: "other", tags: ["shared", "c"] },
        { name: "shared", tags: ["a", "a"] }
      ]
      const messageEncoder = SchemaBinary.encoder(Message, { dictionary: true })
      const messageParser = SchemaBinary.parser(Message, { dictionary: true })
      const decodedMessages = messages.flatMap((value) => messageParser.feedSync(messageEncoder.encode(value)))
      assert.deepStrictEqual(decodedMessages, messages)
    })

    it("round-trips arrays of strings inside row runs across frames", () => {
      const Row = Schema.Struct({ id: Schema.Number, tags: Schema.Array(Schema.String) })
      const Rows = Schema.Array(Row)
      const values = [
        [{ id: 1, tags: ["x"] }],
        [{ id: 2, tags: ["x"] }],
        [{ id: 3, tags: ["x"] }]
      ]
      const encoder = SchemaBinary.encoder(Rows, { dictionary: true })
      const parser = SchemaBinary.parser(Rows, { dictionary: true })
      const decoded = values.flatMap((value) => parser.feedSync(encoder.encode(value)))
      assert.deepStrictEqual(decoded, values)
    })

    it("round-trips batched frames and fragmented feeds", () => {
      const encoder = SchemaBinary.encoder(Message, { dictionary: true })
      const parser = SchemaBinary.parser(Message, { dictionary: true })
      const values = Array.from({ length: 12 }, (_, index) => message(index))
      assert.deepStrictEqual(parser.feedSync(encoder.encodeMany(values)), values)

      const fragmented = SchemaBinary.encoder(Message, { dictionary: true })
      const fragmentedParser = SchemaBinary.parser(Message, { dictionary: true })
      const decoded: Array<unknown> = []
      for (const value of values) {
        const frame = fragmented.encode(value).slice()
        decoded.push(...fragmentedParser.feedSync(frame.subarray(0, 1)))
        decoded.push(...fragmentedParser.feedSync(frame.subarray(1)))
      }
      assert.deepStrictEqual(decoded, values)
    })

    it("keeps the reader in step when a frame fails to encode", () => {
      const encoder = SchemaBinary.encoder(Message, { dictionary: true })
      const parser = SchemaBinary.parser(Message, { dictionary: true })
      const first = message(0)
      const decoded: Array<unknown> = [...parser.feedSync(encoder.encode(first))]
      // Never reaches the reader, so its strings must not reach the writer's
      // tables either.
      assert.include(
        schemaError(() => encoder.encode({ ...message(1), tag: "NeverSent", n: "not a number" })).message,
        "number"
      )
      assert.include(
        schemaError(() => encoder.encodeMany([message(2), { ...message(3), n: "not a number" }])).message,
        "number"
      )
      const next = message(4)
      decoded.push(...parser.feedSync(encoder.encode(next)))
      assert.deepStrictEqual(decoded, [first, next])
    })

    it("reports excess properties before advancing the dictionary", () => {
      const encoder = SchemaBinary.encoder(Message, {
        dictionary: true,
        onExcessProperty: "error"
      })
      const parser = SchemaBinary.parser(Message, { dictionary: true })
      assert.include(
        schemaError(() => encoder.encode({ ...message(0), extra: "NeverSent" })).message,
        "extra"
      )
      assert.include(
        schemaError(() => encoder.encodeMany([message(1), { ...message(2), extra: "NeverSent" }])).message,
        "extra"
      )
      const next = message(3)
      assert.deepStrictEqual(parser.feedSync(encoder.encode(next)), [next])
    })

    it("costs nothing on a field whose strings never repeat", () => {
      const Unique = Schema.Struct({ s: Schema.String })
      const encoder = SchemaBinary.encoder(Unique, { dictionary: true })
      const parser = SchemaBinary.parser(Unique, { dictionary: true })
      const plain = SchemaBinary.encoder(Unique, {})
      const values = Array.from({ length: 200 }, (_, index) => ({ s: `value-${index}` }))
      const decoded: Array<unknown> = []
      let dictionaryBytes = 0
      let plainBytes = 0
      for (const value of values) {
        const frame = encoder.encode(value)
        dictionaryBytes += frame.length
        plainBytes += plain.encode(value).length
        decoded.push(...parser.feedSync(frame))
      }
      assert.deepStrictEqual(decoded, values)
      assert.strictEqual(dictionaryBytes, plainBytes)
    })

    it("rejects a schema the binary layer does not validate on its own", () => {
      const Checked = Schema.Struct({ s: Schema.String.check(Schema.isMinLength(2)) })
      assert.throws(() => SchemaBinary.encoder(Checked, { dictionary: true }), /dictionary/)
      assert.throws(() => SchemaBinary.parser(Checked, { dictionary: true }), /dictionary/)
    })

    it("rejects a reference the stream never sent", () => {
      const encoder = SchemaBinary.encoder(Message, { dictionary: true })
      const parser = SchemaBinary.parser(Message, { dictionary: true })
      for (let index = 0; index < 4; index++) parser.feedSync(encoder.encode(message(index)))
      const frame = encoder.encode(message(4)).slice()
      // Point the tag at a table entry past the end of what was sent.
      const tagged = frame.map((byte) => byte === 1 ? 0xFF : byte)
      assert.throws(() => parser.feedSync(tagged))
    })

    it("stays off by default", () => {
      const encoder = SchemaBinary.encoder(Message, {})
      assert.deepStrictEqual(Array.from(encoder.encode(message(0))), Array.from(encode(Message, message(0))))
    })
  })

  describe("fingerprint mode parser", () => {
    const Person = Schema.Struct({ name: Schema.String, age: Schema.Number })
    const first = { name: "Ada", age: 36 }
    const second = { name: "Grace", age: 45 }

    it("parses concatenated frames, one byte at a time, and mid-frame splits", () => {
      const frames = concat(encodeFingerprint(Person, first), encodeFingerprint(Person, second))
      assert.deepStrictEqual(
        SchemaBinary.parser(Person, { fingerprint: true }).feedSync(frames),
        [first, second]
      )

      const byteParser = SchemaBinary.parser(Person, { fingerprint: true })
      const out: Array<unknown> = []
      for (const byte of frames) out.push(...byteParser.feedSync(new Uint8Array([byte])))
      byteParser.endSync()
      assert.deepStrictEqual(out, [first, second])

      // a split inside the fingerprint must wait rather than fail
      const split = SchemaBinary.parser(Person, { fingerprint: true })
      assert.deepStrictEqual(split.feedSync(frames.subarray(0, 6)), [])
      assert.deepStrictEqual(split.feedSync(frames.subarray(6)), [first, second])
    })

    it("fails closed on a default-mode frame in a fingerprint stream", () => {
      const parser = SchemaBinary.parser(Person, { fingerprint: true })
      const mixed = concat(encodeFingerprint(Person, first), encode(Person, second))
      assert.deepStrictEqual(parser.feedSync(mixed), [first])
      assert.include(
        schemaError(() => parser.feedSync(new Uint8Array(0))).message,
        "Expected version 2 envelope, flags 1"
      )
      assert.include(schemaError(() => parser.endSync()).message, "Expected parser is spent")
    })

    it("honours maxFrameSize and reports truncation at end", () => {
      const bounded = SchemaBinary.parser(Person, { fingerprint: true, maxFrameSize: 4 })
      assert.include(
        schemaError(() => bounded.feedSync(encodeFingerprint(Person, first))).message,
        "Expected frame within maxFrameSize"
      )
      const truncated = SchemaBinary.parser(Person, { fingerprint: true })
      const frame = encodeFingerprint(Person, first)
      assert.deepStrictEqual(truncated.feedSync(frame.subarray(0, frame.length - 2)), [])
      assert.include(schemaError(() => truncated.endSync()).message, "Expected complete value")
    })
  })

  describe("channels", () => {
    const Person = Schema.Struct({ name: Schema.String, age: Schema.Number })
    const ada = { name: "Ada", age: 36 }
    const grace = { name: "Grace", age: 45 }

    it.effect("encode then decode round-trips a stream", () =>
      Effect.gen(function*() {
        const values = yield* Stream.make(ada, grace).pipe(
          Stream.pipeThroughChannel(SchemaBinary.encode(Person)()),
          Stream.pipeThroughChannel(SchemaBinary.decode(Person)()),
          Stream.runCollect
        )

        assert.deepStrictEqual([...values], [ada, grace])
      }))

    it.effect("encode batches a chunk into one concatenated byte element", () =>
      Effect.gen(function*() {
        const frames = yield* Stream.make(ada, grace).pipe(
          Stream.pipeThroughChannel(SchemaBinary.encode(Person)()),
          Stream.runCollect
        )

        assert.deepStrictEqual([...frames], [concat(encode(Person, ada), encode(Person, grace))])
      }))

    it.effect("encode rejects non-number elements in uniform number arrays", () =>
      Effect.gen(function*() {
        for (const value of ["x", undefined, null]) {
          const error = yield* Stream.make([1, value, 3] as any).pipe(
            Stream.pipeThroughChannel(SchemaBinary.encode(Schema.Array(Schema.Number))()),
            Stream.runCollect,
            Effect.flip
          )
          assert.instanceOf(error, Schema.SchemaError)
          assert.include(error.message, "Expected number")
          assert.include(error.message, "at [0][1]")
        }
      }))

    it.effect("encode rejects cycles in recursive inputs", () =>
      Effect.gen(function*() {
        interface Tree {
          readonly children: ReadonlyArray<Tree>
        }
        const tree: Schema.Codec<Tree> = Schema.suspend(() => Schema.Struct({ children: Schema.Array(tree) }))
        const cyclic: { children: Array<Tree> } = { children: [] }
        cyclic.children.push(cyclic)
        const error = yield* Stream.make(cyclic).pipe(
          Stream.pipeThroughChannel(SchemaBinary.encode(tree)()),
          Stream.runCollect,
          Effect.flip
        )
        assert.instanceOf(error, Schema.SchemaError)
        assert.include(error.message, "acyclic")
      }))

    it.effect("encode reports excess properties", () =>
      Effect.gen(function*() {
        const error = yield* Stream.make({ ...ada, extra: true }).pipe(
          Stream.pipeThroughChannel(SchemaBinary.encode(Person, { onExcessProperty: "error" })()),
          Stream.runCollect,
          Effect.flip
        )
        assert.instanceOf(error, Schema.SchemaError)
        assert.include(error.message, "extra")
      }))

    it.effect("decodes a value split across byte chunks", () =>
      Effect.gen(function*() {
        const frame = encode(Person, ada)
        const values = yield* Stream.make(frame.subarray(0, 3), frame.subarray(3)).pipe(
          Stream.pipeThroughChannel(SchemaBinary.decode(Person)()),
          Stream.runCollect
        )

        assert.deepStrictEqual([...values], [ada])
      }))

    it.effect("decodes concatenated frames in one chunk", () =>
      Effect.gen(function*() {
        const bytes = concat(encode(Person, ada), encode(Person, grace)) as Uint8Array<ArrayBuffer>
        const values = yield* Stream.make(bytes).pipe(
          Stream.pipeThroughChannel(SchemaBinary.decode(Person)()),
          Stream.runCollect
        )

        assert.deepStrictEqual([...values], [ada, grace])
      }))

    it.effect("fails deeply nested recursive frames in the error channel", () =>
      Effect.gen(function*() {
        type Nested = ReadonlyArray<Nested>
        let Nested: Schema.Codec<Nested>
        Nested = Schema.Array(Schema.suspend(() => Nested))
        const error = yield* Stream.make(nestedArrayFrame(10_000)).pipe(
          Stream.pipeThroughChannel(SchemaBinary.decode(Nested)()),
          Stream.runCollect,
          Effect.flip
        )

        assert.instanceOf(error, Schema.SchemaError)
        assert.include(error.message, "nesting depth at most")
      }))

    it.effect("fails when the stream ends with an incomplete frame", () =>
      Effect.gen(function*() {
        const frame = encode(Person, ada)
        const error = yield* Stream.make(frame.subarray(0, frame.length - 1)).pipe(
          Stream.pipeThroughChannel(SchemaBinary.decode(Person)()),
          Stream.runCollect,
          Effect.flip
        )

        assert.instanceOf(error, Schema.SchemaError)
        assert.include(error.message, "Expected complete value")
      }))

    it.effect("emits completed values before reporting a later failure", () =>
      Effect.gen(function*() {
        const bad = encode(Person, grace).slice()
        bad[1] = 0x10
        const seen: Array<typeof ada> = []
        const error = yield* Stream.make(
          concat(encode(Person, ada), bad) as Uint8Array<ArrayBuffer>,
          encode(Person, grace)
        ).pipe(
          Stream.pipeThroughChannel(SchemaBinary.decode(Person)()),
          Stream.tap((value) =>
            Effect.sync(() => {
              seen.push(value)
            })
          ),
          Stream.runDrain,
          Effect.flip
        )

        assert.deepStrictEqual(seen, [ada])
        assert.include(error.message, "version 2 envelope, flags 0")
      }))

    it.effect("enforces maxFrameSize on decode and ignores it on encode", () =>
      Effect.gen(function*() {
        const values = yield* Stream.make(ada).pipe(
          Stream.pipeThroughChannel(SchemaBinary.encode(Person, { maxFrameSize: 1 })()),
          Stream.pipeThroughChannel(SchemaBinary.decode(Person)()),
          Stream.runCollect
        )
        assert.deepStrictEqual([...values], [ada])

        const error = yield* Stream.make(encode(Person, ada)).pipe(
          Stream.pipeThroughChannel(SchemaBinary.decode(Person, { maxFrameSize: 2 })()),
          Stream.runCollect,
          Effect.flip
        )
        assert.include(error.message, "Expected frame within maxFrameSize")
      }))

    it.effect("duplex encodes requests and decodes responses with different schemas", () =>
      Effect.gen(function*() {
        const Request = Schema.Struct({ id: Schema.Number })
        const Response = Schema.Struct({ id: Schema.Number, name: Schema.String })
        const socket = SchemaBinary.decode(Request)<Schema.SchemaError>().pipe(
          Channel.map((chunk) => Arr.map(chunk, (request) => ({ id: request.id, name: `user-${request.id}` }))),
          Channel.pipeTo(SchemaBinary.encode(Response)<Schema.SchemaError>())
        )

        const values = yield* Stream.make({ id: 1 }, { id: 2 }).pipe(
          Stream.pipeThroughChannel(
            SchemaBinary.duplex(socket, { inputSchema: Request, outputSchema: Response })
          ),
          Stream.runCollect
        )

        assert.deepStrictEqual([...values], [{ id: 1, name: "user-1" }, { id: 2, name: "user-2" }])
      }))

    it.effect("duplex supports the data-last call shape", () =>
      Effect.gen(function*() {
        const Request = Schema.Struct({ id: Schema.Number })
        const Response = Schema.Struct({ ok: Schema.Boolean })
        const socket = SchemaBinary.decode(Request)<Schema.SchemaError>().pipe(
          Channel.map((chunk) => Arr.map(chunk, () => ({ ok: true }))),
          Channel.pipeTo(SchemaBinary.encode(Response)<Schema.SchemaError>())
        )

        const values = yield* Stream.make({ id: 1 }).pipe(
          Stream.pipeThroughChannel(
            socket.pipe(SchemaBinary.duplex({ inputSchema: Request, outputSchema: Response }))
          ),
          Stream.runCollect
        )

        assert.deepStrictEqual([...values], [{ ok: true }])
      }))

    it.effect("round-trips fingerprint mode through the channel path", () =>
      Effect.gen(function*() {
        const frames = yield* Stream.make(ada, grace).pipe(
          Stream.pipeThroughChannel(SchemaBinary.encode(Person, { fingerprint: true })()),
          Stream.runCollect
        )
        assert.deepStrictEqual(
          [...frames],
          [concat(encodeFingerprint(Person, ada), encodeFingerprint(Person, grace))]
        )

        const values = yield* Stream.fromArray([...frames]).pipe(
          Stream.pipeThroughChannel(SchemaBinary.decode(Person, { fingerprint: true })()),
          Stream.runCollect
        )
        assert.deepStrictEqual([...values], [ada, grace])
      }))

    const AsyncName = Schema.String.pipe(
      Schema.decodeTo(
        Schema.String,
        SchemaTransformation.transformEffect({
          decode: (value) => Effect.promise(() => Promise.resolve(value.toUpperCase())),
          encode: (value) => Effect.promise(() => Promise.resolve(value.toLowerCase()))
        })
      )
    )
    const AsyncPerson = Schema.Struct({ name: AsyncName, age: Schema.Number })

    it.effect("supports async transformations on encode and decode", () =>
      Effect.gen(function*() {
        const frames = yield* Stream.make(ada, grace).pipe(
          Stream.pipeThroughChannel(SchemaBinary.encode(AsyncPerson)()),
          Stream.runCollect
        )
        // the async encode transformation ran before the bytes hit the wire
        assert.deepStrictEqual(
          [...frames],
          [concat(encode(Person, { name: "ada", age: 36 }), encode(Person, { name: "grace", age: 45 }))]
        )

        const values = yield* Stream.fromArray([...frames]).pipe(
          Stream.pipeThroughChannel(SchemaBinary.decode(AsyncPerson)()),
          Stream.runCollect
        )
        assert.deepStrictEqual([...values], [{ name: "ADA", age: 36 }, { name: "GRACE", age: 45 }])
      }))

    it.effect("supports async transformations across a duplex channel", () =>
      Effect.gen(function*() {
        const echo = Channel.identity<
          Arr.NonEmptyReadonlyArray<Uint8Array<ArrayBuffer>>,
          Schema.SchemaError,
          unknown
        >()

        const values = yield* Stream.make(ada).pipe(
          Stream.pipeThroughChannel(
            SchemaBinary.duplex(echo, { inputSchema: AsyncPerson, outputSchema: AsyncPerson })
          ),
          Stream.runCollect
        )

        assert.deepStrictEqual([...values], [{ name: "ADA", age: 36 }])
      }))

    it.effect("emits values decoded before an async transformation failure", () =>
      Effect.gen(function*() {
        const Wire = Schema.Struct({ name: Schema.String })
        const Reader = Schema.Struct({
          name: Schema.String.pipe(
            Schema.decodeTo(
              Schema.String,
              SchemaTransformation.transformEffect({
                decode: (value, options) =>
                  value === "bob"
                    ? Effect.fail(new SchemaIssue.InvalidValue({ expected: "not bob" }, value, options))
                    : Effect.promise(() => Promise.resolve(value)),
                encode: (value) => Effect.succeed(value)
              })
            )
          )
        })
        const bytes = concat(encode(Wire, { name: "ada" }), encode(Wire, { name: "bob" })) as Uint8Array<ArrayBuffer>
        const seen: Array<{ name: string }> = []
        const error = yield* Stream.make(bytes).pipe(
          Stream.pipeThroughChannel(SchemaBinary.decode(Reader)()),
          Stream.tap((value) =>
            Effect.sync(() => {
              seen.push(value)
            })
          ),
          Stream.runDrain,
          Effect.flip
        )

        assert.deepStrictEqual(seen, [{ name: "ada" }])
        assert.include(error.message, "not bob")
      }))
  })
  describe("ordinary schema composition", () => {
    it.effect("uses registered field parsers through every binary entry point", () =>
      Effect.gen(function*() {
        for (const fingerprint of [false, true]) {
          const field = Schema.Number.annotate({ title: "entry point validation" })
          const schema = Schema.Struct({ n: field })
          const ordinary = CompilerRegistry.resolve(field.ast).parser
          let calls = 0
          CompilerRegistry.set(field.ast, {
            decodeEffect(input, options) {
              calls++
              return ordinary(input, options)
            }
          })
          const options = { fingerprint }
          const input = { n: 1 }
          const codec = SchemaBinary.toCodec(schema, options)
          const bytes = Schema.encodeUnknownSync(codec)(input)
          for (const encode of [Schema.encodeUnknownSync(codec), SchemaBinary.encodeUnknownSync(schema, options)]) {
            calls = 0
            assert.deepStrictEqual(encode(input), bytes)
            assert.strictEqual(calls, 1)
          }
          calls = 0
          assert.deepStrictEqual(
            SchemaBinary.encodeManyUnknownSync(schema, options)([input, input]),
            concat(bytes, bytes)
          )
          assert.strictEqual(calls, 2)
          calls = 0
          assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(bytes), input)
          assert.strictEqual(calls, 1)
          for (const dictionary of [false, true]) {
            const writer = SchemaBinary.encoder(schema, { ...options, dictionary })
            const reader = SchemaBinary.parser(schema, { ...options, dictionary })
            calls = 0
            const frame = writer.encode(input)
            assert.strictEqual(calls, 1)
            calls = 0
            assert.deepStrictEqual(reader.feedSync(frame), [input])
            assert.strictEqual(calls, 1)
            calls = 0
            const batch = writer.encodeMany([input, input])
            assert.strictEqual(calls, 2)
            calls = 0
            assert.deepStrictEqual(reader.feedSync(batch), [input, input])
            assert.strictEqual(calls, 2)
            reader.endSync()
          }
          calls = 0
          const frames = yield* Stream.make(input, input).pipe(
            Stream.pipeThroughChannel(SchemaBinary.encode(schema, options)()),
            Stream.runCollect
          )
          assert.strictEqual(calls, 2)
          calls = 0
          const decoded = yield* Stream.fromIterable(frames).pipe(
            Stream.pipeThroughChannel(SchemaBinary.decode(schema, options)()),
            Stream.runCollect
          )
          assert.deepStrictEqual([...decoded], [input, input])
          assert.strictEqual(calls, 2)
        }
      }))

    it("keeps output storage separate from inherited properties", () => {
      const schema = Schema.Struct({ object: Schema.Number, extras: Schema.Number })
      const codec = SchemaBinary.toCodec(schema)
      const input = {
        get object() {
          // oxlint-disable-next-line no-extend-native -- temporary observer, restored below
          Object.defineProperty(Object.prototype, "object", { configurable: true, value: 99, writable: true })
          // oxlint-disable-next-line no-extend-native -- temporary observer, restored below
          Object.defineProperty(Object.prototype, "extras", { configurable: true, value: 99, writable: true })
          return 1
        },
        extras: 2
      }
      try {
        const actual = Schema.encodeUnknownSync(codec)(input)
        const expected = SchemaBinary.encodeUnknownSync(schema)(Schema.encodeUnknownSync(schema)(input))
        assert.deepStrictEqual(actual, expected)
      } finally {
        Reflect.deleteProperty(Object.prototype, "object")
        Reflect.deleteProperty(Object.prototype, "extras")
      }
    })

    it.effect("encodes transformed record values with the shared parser", () =>
      Effect.gen(function*() {
        const schema = Schema.Record(
          Schema.String,
          Schema.Number.pipe(Schema.decode({
            decode: SchemaGetter.passthrough(),
            encode: SchemaGetter.transformEffect((n) => Effect.suspend(() => Effect.succeed(n + 1)))
          }))
        )
        const codec = SchemaBinary.toCodec(schema)
        const input = { z: 1, a: 2 }
        const value = yield* SchemaParser.encodeUnknownEffect(schema)(input)
        const expected = SchemaBinary.encodeUnknownSync(Schema.toEncoded(schema))(value)
        const encode = SchemaParser.encodeUnknownEffect(codec)(input)
        assert.deepStrictEqual(yield* encode, expected)
        assert.deepStrictEqual(yield* encode, expected)
        const results = yield* Effect.all([encode, encode], { concurrency: "unbounded" })
        assert.deepStrictEqual(results, [expected, expected])
      }))

    it("retains observable output assignment while encoding binary structs", () => {
      const key = "__shared_output_binary_setter__"
      const source = Schema.Struct({ [key]: Schema.Number })
      const encode = Schema.encodeUnknownSync(SchemaBinary.toCodec(source))
      let assignments = 0
      const input = {
        get [key]() {
          // oxlint-disable-next-line no-extend-native -- temporary observer, removed below
          Object.defineProperty(Object.prototype, key, {
            configurable: true,
            set(value: unknown) {
              assignments++
              Object.defineProperty(this, key, { value, configurable: true, writable: true, enumerable: true })
            }
          })
          return 42
        }
      }
      try {
        const actual = encode(input)
        assert.strictEqual(assignments, 1)
        assert.deepStrictEqual(actual, SchemaBinary.encodeUnknownSync(source)({ [key]: 42 }))
      } finally {
        Reflect.deleteProperty(Object.prototype, key)
      }
    })

    it("writes identical binary bytes with reordered fields", () => {
      const source = Schema.Struct({
        z: Schema.String.pipe(SchemaBinary.fieldId(3)),
        a: Schema.Number.pipe(SchemaBinary.fieldId(1))
      })
      const value = { z: "x", a: 42 }
      assert.deepStrictEqual(
        Schema.encodeUnknownSync(SchemaBinary.toCodec(source))(value),
        SchemaBinary.encodeUnknownSync(source)(value)
      )
    })
  })
})
