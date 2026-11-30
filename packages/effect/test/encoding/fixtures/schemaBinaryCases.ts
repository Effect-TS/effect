/** @effect-diagnostics schemaNumber:off */
import * as BigDecimal from "effect/BigDecimal"
import * as Cause from "effect/Cause"
import * as Chunk from "effect/Chunk"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as SchemaBinary from "effect/encoding/SchemaBinary"
import * as Exit from "effect/Exit"
import * as HashMap from "effect/HashMap"
import * as HashSet from "effect/HashSet"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

export interface WireCase {
  readonly name: string
  readonly schema: Schema.Codec<any, any>
  readonly values: ReadonlyArray<unknown>
  readonly dictionary?: boolean | undefined
  readonly equals?: ((a: any, b: any) => boolean) | undefined
}

const numbers = [
  0,
  -0,
  1,
  -1,
  63,
  64,
  127,
  128,
  8191,
  8192,
  16383,
  16384,
  0x7FFFFFFF,
  0xFFFFFFFF,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
  0.1,
  -1.25,
  123.456789,
  Math.PI,
  Number.MIN_VALUE,
  Number.MAX_VALUE,
  Infinity,
  -Infinity,
  NaN
]
const strings = [
  "",
  "a",
  "repeat",
  "é",
  "e\u0301",
  "😀",
  "\u0000",
  "界".repeat(50),
  "a".repeat(127),
  "b".repeat(128),
  "repeat",
  "é"
]
const Row = Schema.Struct({ id: Schema.Number, name: Schema.String, flag: Schema.optionalKey(Schema.Boolean) })
const rows = Array.from(
  { length: 40 },
  (_, i) => ({ id: i, name: i % 3 ? "repeat" : "other", ...(i % 4 ? { flag: i % 2 === 0 } : {}) })
)
interface Tree {
  readonly value: number
  readonly children: ReadonlyArray<Tree>
}
const Tree: Schema.Codec<Tree> = Schema.suspend(() =>
  Schema.Struct({ value: Schema.Number, children: Schema.Array(Tree) })
)
let seed = 0x5EED1234
const next = () => {
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  return seed >>> 0
}
const Generated = Schema.Struct({
  n: Schema.Number,
  text: Schema.String,
  flag: Schema.Boolean,
  items: Schema.Array(Schema.Number),
  rest: Schema.Record(Schema.String, Schema.Number)
})
const generated = Array.from(
  { length: 100 },
  () => ({
    n: numbers[next() % numbers.length],
    text: strings[next() % strings.length],
    flag: (next() & 1) === 1,
    items: Array.from({ length: next() % 12 }, () => numbers[next() % numbers.length]),
    rest: { z: next(), a: next(), "é": next() / 100 }
  })
)
const cause = Cause.fromReasons([
  Cause.makeFailReason("failure"),
  Cause.makeDieReason({ reason: "defect" }),
  Cause.makeInterruptReason(),
  Cause.makeInterruptReason(42)
])

const fieldIds = [1, 15, 16, 2047, 2048, 262143, 262144, 33554431, 33554432, 0xFFFFFFFF]

export const wireCases: ReadonlyArray<WireCase> = [
  {
    name: "field-id-boundaries",
    schema: Schema.Struct(Object.fromEntries(fieldIds.map((id) => [
      `f${id}`,
      Schema.Number.pipe(SchemaBinary.fieldId(id))
    ]))),
    values: [0, -0, 1, -1, 0.125, Math.PI].map((n) => Object.fromEntries(fieldIds.map((id) => [`f${id}`, n])))
  },
  { name: "number-boundaries", schema: Schema.Number, values: numbers },
  {
    name: "checked-integers",
    schema: Schema.Int,
    values: [0, -1, 63, 64, 8191, 8192, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]
  },
  { name: "int32", schema: SchemaBinary.int32, values: [-2147483648, -1, 0, 2147483647] },
  { name: "uint32", schema: SchemaBinary.uint32, values: [0, 1, 2147483648, 4294967295] },
  { name: "int64", schema: SchemaBinary.int64, values: [-(1n << 63n), -1n, 0n, (1n << 63n) - 1n] },
  { name: "uint64", schema: SchemaBinary.uint64, values: [0n, 1n, (1n << 64n) - 1n] },
  { name: "bigint", schema: Schema.BigInt, values: [0n, -1n, 63n, 64n, 1n << 100n, -(1n << 100n)] },
  { name: "strings", schema: Schema.String, values: strings, dictionary: true },
  { name: "booleans", schema: Schema.Boolean, values: [false, true] },
  { name: "null", schema: Schema.Null, values: [null] },
  { name: "undefined", schema: Schema.Undefined, values: [undefined] },
  { name: "void", schema: Schema.Void, values: [undefined] },
  { name: "literal-number", schema: Schema.Literal(42), values: [42] },
  { name: "literal-string", schema: Schema.Literal("fixed"), values: ["fixed"], dictionary: true },
  { name: "literal-bigint", schema: Schema.Literal(42n), values: [42n] },
  { name: "literal-boolean", schema: Schema.Literal(true), values: [true] },
  { name: "literal-union", schema: Schema.Literals(["a", "b", "c"]), values: ["a", "b", "c"], dictionary: true },
  { name: "enum", schema: Schema.Enum({ A: "a", B: 42 }), values: ["a", 42] },
  { name: "template-literal", schema: Schema.TemplateLiteral(["id-", Schema.Number]), values: ["id-0", "id-123"] },
  { name: "symbols", schema: Schema.Symbol, values: [Symbol.for(""), Symbol.for("global")] },
  { name: "unique-symbol", schema: Schema.UniqueSymbol(Symbol.for("unique")), values: [Symbol.for("unique")] },
  {
    name: "bytes",
    schema: Schema.Uint8Array,
    values: [
      new Uint8Array(),
      Uint8Array.of(0, 127, 128, 255),
      new Uint8Array(128).fill(171),
      new Uint8Array(16384).fill(205)
    ]
  },
  {
    name: "json",
    schema: Schema.Unknown,
    values: [null, true, 42, "json", [1, "a", null], { z: 1, nested: { x: [false] } }]
  },
  { name: "any", schema: Schema.Any, values: [null, { a: [1, 2] }] },
  { name: "object-keyword", schema: Schema.ObjectKeyword, values: [{ a: 1 }, [1, 2]] },
  { name: "empty-struct", schema: Schema.Struct({}), values: [{}] },
  {
    name: "struct-order",
    schema: Schema.Struct({ z: Schema.String, a: Schema.Number, flag: Schema.Boolean }),
    values: [{ z: "z", a: 1.25, flag: true }, { flag: false, a: -0, z: "" }]
  },
  {
    name: "field-ids",
    schema: Schema.Struct({
      n: Schema.Number.pipe(SchemaBinary.fieldId(1)),
      text: Schema.String.pipe(SchemaBinary.fieldId(16)),
      flag: Schema.Boolean.pipe(SchemaBinary.fieldId(0xFFFFFFFF))
    }),
    values: [{ n: -128, text: "x", flag: false }]
  },
  {
    name: "optional-fields",
    schema: Schema.Struct({
      a: Schema.optionalKey(Schema.Number),
      b: Schema.optionalKey(Schema.Undefined),
      c: Schema.optionalKey(Schema.String)
    }),
    values: [{}, { a: 0 }, { b: undefined }, { a: -0, b: undefined, c: "" }]
  },
  {
    name: "record-sorted-keys",
    schema: Schema.Record(Schema.String, Schema.Number),
    values: [
      {},
      { z: 1, a: 2, "é": 3, "😀": 4 },
      { "10": 10, "2": 2, "__proto__": 0, constructor: 1 },
      JSON.parse("{\"__proto__\":42,\"a\":1}")
    ],
    dictionary: true
  },
  {
    name: "struct-rest",
    schema: Schema.StructWithRest(Schema.Struct({ fixed: Schema.Number }), [
      Schema.Record(Schema.String, Schema.Number)
    ]),
    values: [{ fixed: 1 }, { z: -1, fixed: 1.25, a: 2 }],
    dictionary: true
  },
  {
    name: "filtered-record-keys",
    schema: Schema.Record(Schema.String.check(Schema.isPattern(/^a/)), Schema.Number),
    values: [{ a: 1, abc: 2 }]
  },
  {
    name: "tagged-union",
    schema: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("a"), n: Schema.Number }),
      Schema.Struct({ kind: Schema.Literal("b"), text: Schema.String })
    ]),
    values: [{ kind: "a", n: 0.125 }, { kind: "b", text: "repeat" }],
    dictionary: true
  },
  {
    name: "mixed-union",
    schema: Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null]),
    values: ["a", 42, true, null]
  },
  {
    name: "tuple",
    schema: Schema.Tuple([Schema.String, Schema.Number, Schema.Boolean]),
    values: [["tuple", Math.PI, false]]
  },
  {
    name: "optional-tuple",
    schema: Schema.Tuple([Schema.String, Schema.optionalKey(Schema.Number)]),
    values: [["a"], ["a", 42]]
  },
  {
    name: "rest-tuple",
    schema: Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Number, Schema.Boolean]),
    values: [["a", true], ["b", 1, 2, false]]
  },
  {
    name: "tagged-tuples",
    schema: Schema.Union([
      Schema.Tuple([Schema.Literal("a"), Schema.Number]),
      Schema.Tuple([Schema.Literal("b"), Schema.String])
    ]),
    values: [["a", 42], ["b", "repeat"]]
  },
  {
    name: "number-arrays",
    schema: Schema.Array(Schema.Number),
    values: [[], [0], [1, 2, 127, 128], [0.1, 1.25, -1.25], [Math.PI, 1, -0, NaN, Infinity], numbers]
  },
  {
    name: "optional-number-arrays",
    schema: Schema.Array(Schema.optionalKey(Schema.Number)),
    values: [[], [Math.PI, -0, 1], [1, 2.5]]
  },
  { name: "integer-arrays", schema: Schema.Array(Schema.Int), values: [[], [1, -1, 63, 64, Number.MAX_SAFE_INTEGER]] },
  { name: "fixed-arrays", schema: Schema.Array(SchemaBinary.int32), values: [[], [0, -1, -2147483648, 2147483647]] },
  { name: "uint32-arrays", schema: Schema.Array(SchemaBinary.uint32), values: [[0, 0xFFFFFFFF]] },
  { name: "int64-arrays", schema: Schema.Array(SchemaBinary.int64), values: [[-(1n << 63n), 0n, (1n << 63n) - 1n]] },
  { name: "uint64-arrays", schema: Schema.Array(SchemaBinary.uint64), values: [[0n, (1n << 64n) - 1n]] },
  { name: "date-arrays", schema: Schema.Array(Schema.Date), values: [[new Date(0), new Date(-123456789)]] },
  { name: "bigint-arrays", schema: Schema.Array(Schema.BigInt), values: [[0n, -1n, 1n << 100n]] },
  { name: "literal-arrays", schema: Schema.Array(Schema.Literal(42)), values: [[], [42, 42]] },
  {
    name: "array-lengths",
    schema: Schema.Array(Schema.Number),
    values: [127, 128, 256].map((length) => Array.from({ length }, (_, i) => i % 4 ? i : Math.PI))
  },
  {
    name: "string-arrays",
    schema: Schema.Array(Schema.String),
    values: [[], ["a", "a", "b", "a"], strings],
    dictionary: true
  },
  {
    name: "boolean-arrays",
    schema: Schema.Array(Schema.Boolean),
    values: [[], [true, false, true, true, false, false, true, false, true]]
  },
  { name: "null-arrays", schema: Schema.Array(Schema.Null), values: [[], [null, null, null]] },
  { name: "undefined-arrays", schema: Schema.Array(Schema.Undefined), values: [[], [undefined, undefined]] },
  { name: "empty-never-array", schema: Schema.Array(Schema.Never), values: [[]] },
  { name: "nested-arrays", schema: Schema.Array(Schema.Array(Schema.Number)), values: [[[], [1, 2], [Math.PI, -0]]] },
  {
    name: "row-runs",
    schema: Schema.Array(Row),
    values: [[], rows.slice(0, 1), rows.slice(0, 8), rows],
    dictionary: true
  },
  {
    name: "row-interning",
    schema: Schema.Array(
      Schema.StructWithRest(
        Schema.Struct({
          text: Schema.String,
          tags: Schema.Array(Schema.String),
          data: Schema.Record(Schema.String, Schema.Number)
        }),
        [Schema.Record(
          Schema.String,
          Schema.Union([Schema.String, Schema.Array(Schema.String), Schema.Record(Schema.String, Schema.Number)])
        )]
      )
    ),
    values: [
      Array.from(
        { length: 20 },
        (_, i) => ({
          text: "repeat",
          tags: ["a", "a", "b"],
          data: { repeated: i, other: i + 1 },
          extra: "repeat",
          ...(i % 2 ? { another: "repeat" } : {})
        })
      )
    ],
    dictionary: true
  },
  ...[8, 9, 30, 31].map((size): WireCase => ({
    name: `row-field-count-${size}`,
    schema: Schema.Array(
      Schema.Struct(
        Object.fromEntries(Array.from({ length: size }, (_, i) => [`f${i}`, Schema.optionalKey(Schema.Number)]))
      )
    ),
    values: [[{}, Object.fromEntries(Array.from({ length: size }, (_, i) => [`f${i}`, i])), { f0: 0 }]]
  })),
  {
    name: "recursive-tree",
    schema: Tree,
    values: [{ value: 0, children: [] }, {
      value: 1,
      children: [{ value: 2, children: [] }, { value: 3, children: [{ value: 4, children: [] }] }]
    }]
  },
  { name: "date", schema: Schema.Date, values: [new Date(0), new Date(-123456789), new Date(8640000000000000)] },
  { name: "utc", schema: Schema.DateTimeUtc, values: [DateTime.makeUnsafe(0), DateTime.makeUnsafe(-123456789)] },
  {
    name: "zoned",
    schema: Schema.DateTimeZoned,
    values: [
      DateTime.makeZonedUnsafe(123456789, { timeZone: 3600000 }),
      DateTime.makeZonedUnsafe(123456789, { timeZone: "Europe/London" })
    ]
  },
  {
    name: "duration",
    schema: Schema.Duration,
    values: [
      Duration.nanos(0n),
      Duration.nanos(-7n),
      Duration.nanos(1500000n),
      Duration.infinity,
      Duration.negativeInfinity
    ]
  },
  // Equality ignores the lazy normalization cache populated during encoding.
  {
    name: "decimal",
    schema: Schema.BigDecimal,
    values: [BigDecimal.make(0n, 0), BigDecimal.make(1n, 0), BigDecimal.make(-123n, -4)],
    equals: BigDecimal.Equivalence
  },
  {
    name: "option",
    schema: Schema.Option(Schema.String),
    values: [Option.none(), Option.some("repeat")],
    dictionary: true
  },
  {
    name: "result",
    schema: Schema.Result(Schema.Number, Schema.String),
    values: [Result.succeed(42), Result.fail("failure")],
    dictionary: true
  },
  { name: "cause-reasons", schema: Schema.CauseReason(Schema.String, Schema.Unknown), values: cause.reasons },
  { name: "cause", schema: Schema.Cause(Schema.String, Schema.Unknown), values: [Cause.empty, cause] },
  {
    name: "exit",
    schema: Schema.Exit(Schema.Number, Schema.String, Schema.Unknown),
    values: [Exit.succeed(42), Exit.failCause(cause)]
  },
  { name: "chunk", schema: Schema.Chunk(Schema.Number), values: [Chunk.empty(), Chunk.make(1, 2, 3)] },
  {
    name: "hash-map",
    schema: Schema.HashMap(Schema.String, Schema.Number),
    values: [HashMap.empty(), HashMap.make(["a", 1], ["b", 2])]
  },
  { name: "hash-set", schema: Schema.HashSet(Schema.String), values: [HashSet.empty(), HashSet.make("a", "b")] },
  { name: "redacted", schema: Schema.Redacted(Schema.String), values: [Redacted.make("secret")] },
  { name: "transformation", schema: Schema.Struct({ n: Schema.NumberFromString }), values: [{ n: 42 }, { n: -1.25 }] },
  {
    name: "checked",
    schema: Schema.Struct({ n: Schema.Number.check(Schema.isGreaterThan(0)) }),
    values: [{ n: 1 }, { n: 1.25 }]
  },
  { name: "generated-nested", schema: Generated, values: generated }
]
