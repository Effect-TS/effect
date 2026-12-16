import {
  BigDecimal,
  Chunk,
  DateTime,
  Duration,
  HashMap,
  HashSet,
  Option,
  Redacted,
  Result,
  Schema,
  SchemaGetter
} from "effect"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("toFormatter", () => {
  it("Never", () => {
    const format = Schema.toFormatter(Schema.Never)
    Assert.strictEquals(format(1 as never), "never")
  })

  it("Any", () => {
    const format = Schema.toFormatter(Schema.Any)
    Assert.strictEquals(format(1), "1")
    Assert.strictEquals(format("a"), `"a"`)
    Assert.strictEquals(format(true), "true")
    Assert.strictEquals(format(false), "false")
    Assert.strictEquals(format(null), "null")
    Assert.strictEquals(format(undefined), "undefined")
    Assert.strictEquals(format({ a: 1 }), `{"a":1}`)
    Assert.strictEquals(format([1, 2, 3]), `[1,2,3]`)
  })

  it("Unknown", () => {
    const format = Schema.toFormatter(Schema.Unknown)
    Assert.strictEquals(format(1), "1")
    Assert.strictEquals(format("a"), `"a"`)
    Assert.strictEquals(format(true), "true")
    Assert.strictEquals(format(false), "false")
    Assert.strictEquals(format(null), "null")
    Assert.strictEquals(format(undefined), "undefined")
    Assert.strictEquals(format({ a: 1 }), `{"a":1}`)
    Assert.strictEquals(format([1, 2, 3]), `[1,2,3]`)
  })

  it("Void", () => {
    const format = Schema.toFormatter(Schema.Void)
    Assert.strictEquals(format(undefined), "void")
  })

  it("Null", () => {
    const format = Schema.toFormatter(Schema.Null)
    Assert.strictEquals(format(null), "null")
  })

  it("String", () => {
    const format = Schema.toFormatter(Schema.String)
    Assert.strictEquals(format("a"), `"a"`)
  })

  it("Number", () => {
    const format = Schema.toFormatter(Schema.Number)
    Assert.strictEquals(format(1), "1")
  })

  it("Boolean", () => {
    const format = Schema.toFormatter(Schema.Boolean)
    Assert.strictEquals(format(true), "true")
    Assert.strictEquals(format(false), "false")
  })

  it("BigInt", () => {
    const format = Schema.toFormatter(Schema.BigInt)
    Assert.strictEquals(format(1n), "1n")
  })

  it("Symbol", () => {
    const format = Schema.toFormatter(Schema.Symbol)
    Assert.strictEquals(format(Symbol.for("a")), "Symbol(a)")
  })

  it("UniqueSymbol", () => {
    const format = Schema.toFormatter(Schema.UniqueSymbol(Symbol.for("a")))
    Assert.strictEquals(format(Symbol.for("a")), "Symbol(a)")
  })

  it("ObjectKeyword", () => {
    const format = Schema.toFormatter(Schema.ObjectKeyword)
    Assert.strictEquals(format({}), "{}")
    Assert.strictEquals(format({ a: 1 }), `{"a":1}`)
    Assert.strictEquals(format([1, 2, 3]), `[1,2,3]`)
  })

  describe("Literal", () => {
    it("string", () => {
      const format = Schema.toFormatter(Schema.Literal("a"))
      Assert.strictEquals(format("a"), `"a"`)
    })

    it("number", () => {
      const format = Schema.toFormatter(Schema.Literal(1))
      Assert.strictEquals(format(1), "1")
    })

    it("boolean", () => {
      const format = Schema.toFormatter(Schema.Literal(true))
      Assert.strictEquals(format(true), "true")
    })

    it("bigint", () => {
      const format = Schema.toFormatter(Schema.Literal(1n))
      Assert.strictEquals(format(1n), "1n")
    })
  })

  it("Literals", () => {
    const format = Schema.toFormatter(Schema.Literals(["a", "b", "c"]))
    Assert.strictEquals(format("a"), `"a"`)
    Assert.strictEquals(format("b"), `"b"`)
    Assert.strictEquals(format("c"), `"c"`)
  })

  it("TemplateLiteral", () => {
    const format = Schema.toFormatter(Schema.TemplateLiteral([Schema.Literal("a"), Schema.String]))
    Assert.strictEquals(format("a"), `"a"`)
    Assert.strictEquals(format("ab"), `"ab"`)
  })

  describe("Enum", () => {
    it("Numeric enum", () => {
      enum Fruits {
        Apple,
        Banana
      }
      const format = Schema.toFormatter(Schema.Enum(Fruits))
      Assert.strictEquals(format(Fruits.Apple), "0")
    })

    it("String enum", () => {
      enum Fruits {
        Apple = "apple",
        Banana = "banana",
        Cantaloupe = 0
      }
      const format = Schema.toFormatter(Schema.Enum(Fruits))
      Assert.strictEquals(format(Fruits.Apple), `"apple"`)
    })

    it("Const enum", () => {
      const Fruits = {
        Apple: "apple",
        Banana: "banana",
        Cantaloupe: 3
      } as const
      const format = Schema.toFormatter(Schema.Enum(Fruits))
      Assert.strictEquals(format(Fruits.Apple), `"apple"`)
    })
  })

  it("Union", () => {
    const format = Schema.toFormatter(Schema.Union([Schema.String, Schema.Number]))
    Assert.strictEquals(format("a"), `"a"`)
    Assert.strictEquals(format(1), "1")
  })

  it("precompiles Union members", () => {
    let derivations = 0
    const String = Schema.String.pipe(
      Schema.overrideToFormatter(() => {
        derivations++
        return (s) => s.toUpperCase()
      })
    )
    const format = Schema.toFormatter(Schema.Union([String, Schema.Number, Schema.Never]))

    Assert.strictEquals(derivations, 1)
    Assert.strictEquals(format("a"), "A")
    Assert.strictEquals(format("b"), "B")
    Assert.strictEquals(derivations, 1)
  })

  it("selects transformed Union members on the Type side", () => {
    const Target = Schema.Struct({ value: Schema.String }).pipe(
      Schema.overrideToFormatter(() => (a) => `formatted:${a.value}`)
    )
    const Transformed = Schema.String.pipe(
      Schema.decodeTo(Target, {
        decode: SchemaGetter.transform((s) => ({ value: s })),
        encode: SchemaGetter.transform((a) => a.value)
      })
    )
    const format = Schema.toFormatter(Schema.Union([Transformed, Schema.Boolean]))

    Assert.strictEquals(format({ value: "a" }), "formatted:a")
  })

  it("preserves Union member formatter annotations", () => {
    const member = Schema.String.pipe(
      Schema.flip,
      Schema.check(Schema.makeFilter(() => true)),
      Schema.flip,
      Schema.overrideToFormatter(() => (s) => s.toUpperCase())
    )
    const format = Schema.toFormatter(Schema.Union([member, Schema.Number]))

    Assert.strictEquals(format("a"), "A")
  })

  it("passes type-side AST nodes to onBefore", () => {
    const schema = Schema.Struct({ value: Schema.NumberFromString }).pipe(Schema.fromJsonString)
    const format = Schema.toFormatter(schema, {
      onBefore: (ast) => {
        Assert.strictEquals(ast.encoding, undefined)
        if (ast._tag === "Number") {
          return (value: number) => `number:${value}`
        }
      }
    })

    Assert.strictEquals(format({ value: 1 }), `{ "value": number:1 }`)
  })

  it("selects decoded Union members when onBefore calls recur with a codec AST", () => {
    const schema = Schema.Union([Schema.NumberFromString, Schema.Boolean])
    const format = Schema.toFormatter(Schema.Unknown, {
      onBefore: (ast, recur) => {
        if (ast._tag === "Unknown") return recur(schema.ast)
        if (ast._tag === "Number") return (value: number) => `number:${value}`
      }
    })

    Assert.strictEquals(format(1), "number:1")
  })

  describe("Tuple", () => {
    it("empty", () => {
      const format = Schema.toFormatter(Schema.Tuple([]))
      Assert.strictEquals(format([]), "[]")
    })

    it("elements", () => {
      const format = Schema.toFormatter(Schema.Tuple([Schema.Option(Schema.String)]))
      Assert.strictEquals(format([Option.some("a")]), `[some("a")]`)
      Assert.strictEquals(format([Option.none()]), `[none()]`)
    })
  })

  it("Array", () => {
    const format = Schema.toFormatter(Schema.Array(Schema.Option(Schema.String)))
    Assert.strictEquals(format([Option.some("a")]), `[some("a")]`)
    Assert.strictEquals(format([Option.none()]), `[none()]`)
  })

  it("TupleWithRest", () => {
    const format = Schema.toFormatter(
      Schema.TupleWithRest(Schema.Tuple([Schema.Option(Schema.Boolean)]), [
        Schema.Option(Schema.Number),
        Schema.Option(Schema.String)
      ])
    )
    Assert.strictEquals(
      format([Option.some(true), Option.some(1), Option.some("a")]),
      `[some(true), some(1), some("a")]`
    )
    Assert.strictEquals(format([Option.none(), Option.none(), Option.some("a")]), `[none(), none(), some("a")]`)
  })

  it("TupleWithRest with multiple post-rest elements", () => {
    const format = Schema.toFormatter(
      Schema.TupleWithRest(Schema.Tuple([Schema.String]), [
        Schema.String,
        Schema.Number,
        Schema.Boolean,
        Schema.String
      ])
    )
    Assert.strictEquals(format(["head", "tail", 1, true, "last"]), `["head", "tail", 1, true, "last"]`)
  })

  describe("rest elements", () => {
    // Pairwise distinct, so a rest element read at the wrong index is observable.
    const Tagged = (label: string) =>
      Schema.String.pipe(Schema.overrideToFormatter(() => (s: string) => `${label}:${s}`))
    const A = Tagged("A")
    const B = Tagged("B")
    const C = Tagged("C")

    it("one trailing element after the rest element", () => {
      const format = Schema.toFormatter(Schema.TupleWithRest(Schema.Tuple([A]), [B, C]))
      Assert.strictEquals(format(["x", "z"]), `[A:x, C:z]`)
      Assert.strictEquals(format(["x", "y", "z"]), `[A:x, B:y, C:z]`)
      Assert.strictEquals(format(["x", "y1", "y2", "z"]), `[A:x, B:y1, B:y2, C:z]`)
    })

    it("multiple trailing elements after the rest element", () => {
      const D = Tagged("D")
      const format = Schema.toFormatter(Schema.TupleWithRest(Schema.Tuple([A]), [B, C, D]))
      Assert.strictEquals(format(["x", "z", "w"]), `[A:x, C:z, D:w]`)
      Assert.strictEquals(format(["x", "y", "z", "w"]), `[A:x, B:y, C:z, D:w]`)
      Assert.strictEquals(format(["x", "y1", "y2", "z", "w"]), `[A:x, B:y1, B:y2, C:z, D:w]`)
    })
  })

  describe("Struct", () => {
    it("empty", () => {
      const format = Schema.toFormatter(Schema.Struct({}))
      Assert.strictEquals(format({}), "{}")
      Assert.strictEquals(format(1), "1")
      Assert.strictEquals(format("a"), `"a"`)
      Assert.strictEquals(format(true), "true")
      Assert.strictEquals(format(false), "false")
      Assert.strictEquals(format({ a: 1 }), `{"a":1}`)
      Assert.strictEquals(format([1, 2, 3]), `[1,2,3]`)
    })

    it("required fields", () => {
      const format = Schema.toFormatter(Schema.Struct({
        a: Schema.Option(Schema.String)
      }))
      Assert.strictEquals(format({ a: Option.some("a") }), `{ "a": some("a") }`)
      Assert.strictEquals(format({ a: Option.none() }), `{ "a": none() }`)
    })

    it("required field with undefined", () => {
      const format = Schema.toFormatter(Schema.Struct({
        a: Schema.Option(Schema.UndefinedOr(Schema.String))
      }))
      Assert.strictEquals(format({ a: Option.some("a") }), `{ "a": some("a") }`)
      Assert.strictEquals(format({ a: Option.some(undefined) }), `{ "a": some(undefined) }`)
      Assert.strictEquals(format({ a: Option.none() }), `{ "a": none() }`)
    })

    it("optionalKey field", () => {
      const format = Schema.toFormatter(Schema.Struct({
        a: Schema.optionalKey(Schema.Option(Schema.String))
      }))
      Assert.strictEquals(format({ a: Option.some("a") }), `{ "a": some("a") }`)
      Assert.strictEquals(format({ a: Option.none() }), `{ "a": none() }`)
      Assert.strictEquals(format({}), `{}`)
    })

    it("optional field", () => {
      const format = Schema.toFormatter(Schema.Struct({
        a: Schema.optional(Schema.Option(Schema.String))
      }))
      Assert.strictEquals(format({ a: Option.some("a") }), `{ "a": some("a") }`)
      Assert.strictEquals(format({ a: Option.none() }), `{ "a": none() }`)
      Assert.strictEquals(format({ a: undefined }), `{ "a": undefined }`)
      Assert.strictEquals(format({}), `{}`)
    })
  })

  describe("Record", () => {
    it("Record(String, Option(Number))", () => {
      const format = Schema.toFormatter(Schema.Record(Schema.String, Schema.Option(Schema.Number)))
      Assert.strictEquals(format({ a: Option.some(1) }), `{ "a": some(1) }`)
      Assert.strictEquals(format({ a: Option.none() }), `{ "a": none() }`)
    })

    it("Record(String.check, Option(Number)) should use the key checks to select keys", () => {
      const format = Schema.toFormatter(Schema.Record(
        Schema.String.check(Schema.isPattern(/^a/)),
        Schema.Option(Schema.Number)
      ))
      Assert.strictEquals(format({ a: Option.some(1), b: Option.some(2) }), `{ "a": some(1) }`)
    })

    it("Record with a transformed key should select keys by the decoded key", () => {
      const UpperCase = Schema.String.check(Schema.isPattern(/^[a-z]+$/)).pipe(
        Schema.decodeTo(Schema.String.check(Schema.isPattern(/^[A-Z]+$/)), {
          decode: SchemaGetter.transform((s: string) => s.toUpperCase()),
          encode: SchemaGetter.transform((s: string) => s.toLowerCase())
        })
      )
      const format = Schema.toFormatter(Schema.Record(UpperCase, Schema.Option(Schema.Number)))
      Assert.strictEquals(format({ A: Option.some(1) }), `{ "A": some(1) }`)
    })

    it("Record(Symbol, Option(Number))", () => {
      const format = Schema.toFormatter(Schema.Record(Schema.Symbol, Schema.Option(Schema.Number)))
      Assert.strictEquals(format({ [Symbol.for("a")]: Option.some(1) }), `{ Symbol(a): some(1) }`)
      Assert.strictEquals(format({ [Symbol.for("a")]: Option.none() }), `{ Symbol(a): none() }`)
    })
  })

  it("StructWithRest", () => {
    const format = Schema.toFormatter(Schema.StructWithRest(
      Schema.Struct({ a: Schema.Number }),
      [Schema.Record(Schema.String, Schema.Number)]
    ))
    Assert.strictEquals(format({ a: 1, b: 2 }), `{ "a": 1, "b": 2 }`)
  })

  it("Class", () => {
    class A extends Schema.Class<A>("A")({
      a: Schema.Option(Schema.String)
    }) {}
    const format = Schema.toFormatter(A)
    Assert.strictEquals(format(new A({ a: Option.some("a") })), `A({ "a": some("a") })`)
    Assert.strictEquals(format(new A({ a: Option.none() })), `A({ "a": none() })`)
  })

  describe("suspend", () => {
    it("compiles a recursive schema once", () => {
      interface Tree {
        readonly a: number
        readonly as: ReadonlyArray<Tree>
      }
      let compiled = 0
      const Tree = Schema.Struct({
        a: Schema.Number.pipe(Schema.overrideToFormatter(() => {
          compiled++
          return String
        })),
        as: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => Tree))
      })
      const format = Schema.toFormatter(Tree)
      Assert.strictEquals(
        format({ a: 1, as: [{ a: 2, as: [{ a: 3, as: [] }] }] }),
        `{ "a": 1, "as": [{ "a": 2, "as": [{ "a": 3, "as": [] }] }] }`
      )
      Assert.strictEquals(compiled, 1)
    })

    it("Tuple", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema = Schema.Tuple([
        Schema.Number,
        Schema.NullOr(Rec)
      ])
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(format([1, null]), `[1, null]`)
      Assert.strictEquals(format([1, [2, null]]), `[1, [2, null]]`)
    })

    it("Array", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema: any = Schema.Array(Schema.Union([Schema.String, Rec]))
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(format(["a"]), `["a"]`)
    })

    it("Struct", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema = Schema.Struct({
        a: Schema.String,
        as: Schema.Array(Rec)
      })
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(
        format({ a: "a", as: [{ a: "b", as: [] }, { a: "c", as: [] }] }),
        `{ "a": "a", "as": [{ "a": "b", "as": [] }, { "a": "c", "as": [] }] }`
      )
    })

    it("Record", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema = Schema.Record(Schema.String, Rec)
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(format({ a: { a: { a: {} } } }), `{ "a": { "a": { "a": {} } } }`)
    })

    it("optional", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema: any = Schema.Struct({
        a: Schema.optional(Rec)
      })
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(format({ a: "a" }), `{ "a": "a" }`)
    })

    it("Array + Array", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema: any = Schema.Struct({
        a: Schema.Array(Rec),
        b: Schema.Array(Rec)
      })
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(
        format({
          a: [{ a: [{ a: [], b: [] }], b: [] }],
          b: [{ a: [], b: [] }]
        }),
        `{ "a": [{ "a": [{ "a": [], "b": [] }], "b": [] }], "b": [{ "a": [], "b": [] }] }`
      )
    })

    it("optional + Array", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema: any = Schema.Struct({
        a: Schema.optional(Rec),
        b: Schema.Array(Rec)
      })
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(format({ a: "a", b: [{ a: "b", b: [] }] }), `{ "a": "a", "b": [{ "a": "b", "b": [] }] }`)
    })

    it("mutually suspended schemas", () => {
      interface Expression {
        readonly type: "expression"
        readonly value: number | Operation
      }

      interface Operation {
        readonly type: "operation"
        readonly operator: "+" | "-"
        readonly left: Expression
        readonly right: Expression
      }

      const Expression = Schema.Struct({
        type: Schema.Literal("expression"),
        value: Schema.Union([Schema.Finite, Schema.suspend((): Schema.Codec<Operation> => Operation)])
      })

      const Operation = Schema.Struct({
        type: Schema.Literal("operation"),
        operator: Schema.Literals(["+", "-"]),
        left: Expression,
        right: Expression
      })
      const format = Schema.toFormatter(Operation)
      Assert.strictEquals(
        format({
          type: "operation",
          operator: "+",
          left: { type: "expression", value: 1 },
          right: { type: "expression", value: 2 }
        }),
        `{ "type": "operation", "operator": "+", "left": { "type": "expression", "value": 1 }, "right": { "type": "expression", "value": 2 } }`
      )
    })

    it("Option", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema = Schema.Struct({
        a: Schema.String,
        as: Schema.Option(Rec)
      })
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(
        format({ a: "a", as: Option.some({ a: "b", as: Option.none() }) }),
        `{ "a": "a", "as": some({ "a": "b", "as": none() }) }`
      )
    })

    it("ReadonlySet", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema = Schema.ReadonlySet(Rec)
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(format(new Set()), `ReadonlySet(0) {}`)
      Assert.strictEquals(
        format(new Set([new Set([new Set()])])),
        `ReadonlySet(1) { ReadonlySet(1) { ReadonlySet(0) {} } }`
      )
    })

    it("ReadonlyMap", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema = Schema.ReadonlyMap(Schema.String, Rec)
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(format(new Map()), `ReadonlyMap(0) {}`)
      Assert.strictEquals(
        format(new Map([["a", new Map([["b", new Map()]])]])),
        `ReadonlyMap(1) { "a" => ReadonlyMap(1) { "b" => ReadonlyMap(0) {} } }`
      )
    })

    it("HashMap", () => {
      const Rec = Schema.suspend((): Schema.Codec<unknown> => schema)
      const schema = Schema.HashMap(Schema.String, Rec)
      const format = Schema.toFormatter(schema)
      Assert.strictEquals(format(HashMap.empty()), `HashMap(0) {}`)
      Assert.strictEquals(
        format(HashMap.make(["a", HashMap.make(["b", HashMap.empty()])])),
        `HashMap(1) { "a" => HashMap(1) { "b" => HashMap(0) {} } }`
      )
    })
  })

  it("Date", () => {
    const format = Schema.toFormatter(Schema.Date)
    Assert.strictEquals(format(new Date(0)), "1970-01-01T00:00:00.000Z")
  })

  it("URL", () => {
    const format = Schema.toFormatter(Schema.URL)
    Assert.strictEquals(format(new URL("https://www.example.com")), "https://www.example.com/")
  })

  it("RegExp", () => {
    const format = Schema.toFormatter(Schema.RegExp)
    Assert.strictEquals(format(/a/), `/a/`)
    Assert.strictEquals(format(/a/i), `/a/i`)
  })

  it("Option(String)", () => {
    const format = Schema.toFormatter(Schema.Option(Schema.String))
    Assert.strictEquals(format(Option.some("a")), `some("a")`)
    Assert.strictEquals(format(Option.none()), "none()")
  })

  it("Result(Number, String)", () => {
    const format = Schema.toFormatter(Schema.Result(Schema.Number, Schema.String))
    Assert.strictEquals(format(Result.succeed(1)), `success(1)`)
    Assert.strictEquals(format(Result.fail("a")), `failure("a")`)
  })

  it("ReadonlyMap(String, Option(Number))", () => {
    const format = Schema.toFormatter(Schema.ReadonlyMap(Schema.String, Schema.Option(Schema.Number)))
    Assert.strictEquals(format(new Map([["a", Option.some(1)]])), `ReadonlyMap(1) { "a" => some(1) }`)
    Assert.strictEquals(format(new Map([["a", Option.none()]])), `ReadonlyMap(1) { "a" => none() }`)
  })

  it("HashMap(String, Option(Number))", () => {
    const format = Schema.toFormatter(Schema.HashMap(Schema.String, Schema.Option(Schema.Number)))
    Assert.strictEquals(format(HashMap.make(["a", Option.some(1)])), `HashMap(1) { "a" => some(1) }`)
    Assert.strictEquals(format(HashMap.make(["a", Option.none()])), `HashMap(1) { "a" => none() }`)
  })

  it("ReadonlySet(Symbol)", () => {
    const format = Schema.toFormatter(Schema.ReadonlySet(Schema.Symbol))
    Assert.strictEquals(format(new Set([Symbol.for("b"), Symbol.for("a")])), `ReadonlySet(2) { Symbol(a), Symbol(b) }`)
  })

  it("ReadonlyMap(Symbol, String)", () => {
    const format = Schema.toFormatter(Schema.ReadonlyMap(Schema.Symbol, Schema.String))
    Assert.strictEquals(
      format(new Map([[Symbol.for("b"), "y"], [Symbol.for("a"), "x"]])),
      `ReadonlyMap(2) { Symbol(a) => "x", Symbol(b) => "y" }`
    )
  })

  it("HashSet(Symbol)", () => {
    const format = Schema.toFormatter(Schema.HashSet(Schema.Symbol))
    Assert.strictEquals(format(HashSet.make(Symbol.for("b"), Symbol.for("a"))), `HashSet(2) { Symbol(a), Symbol(b) }`)
  })

  it("HashMap(Symbol, String)", () => {
    const format = Schema.toFormatter(Schema.HashMap(Schema.Symbol, Schema.String))
    Assert.strictEquals(
      format(HashMap.make([Symbol.for("b"), "y"], [Symbol.for("a"), "x"])),
      `HashMap(2) { Symbol(a) => "x", Symbol(b) => "y" }`
    )
  })

  it("Chunk(Symbol)", () => {
    const format = Schema.toFormatter(Schema.Chunk(Schema.Symbol))
    Assert.strictEquals(format(Chunk.make(Symbol.for("b"), Symbol.for("a"))), `Chunk(2) { Symbol(b), Symbol(a) }`)
  })

  describe("Redacted", () => {
    it("Redacted(String)", () => {
      const format = Schema.toFormatter(Schema.Redacted(Schema.String))
      Assert.strictEquals(format(Redacted.make("a")), `<redacted>`)
    })

    it("with label", () => {
      const format = Schema.toFormatter(Schema.Redacted(Schema.String, { label: "password" }))
      Assert.strictEquals(format(Redacted.make("a", { label: "password" })), `<redacted:password>`)
    })
  })

  it("Duration", () => {
    const format = Schema.toFormatter(Schema.Duration)
    Assert.strictEquals(format(Duration.millis(100)), `100 millis`)
    Assert.strictEquals(format(Duration.nanos(1000n)), `1000 nanos`)
    Assert.strictEquals(format(Duration.infinity), "Infinity")
    Assert.strictEquals(format(Duration.negativeInfinity), "-Infinity")
  })

  it("BigDecimal", () => {
    const format = Schema.toFormatter(Schema.BigDecimal)
    Assert.strictEquals(format(BigDecimal.fromStringUnsafe("123.45")), "123.45")
    Assert.strictEquals(format(BigDecimal.fromStringUnsafe("-5")), "-5")
    Assert.strictEquals(format(BigDecimal.fromStringUnsafe("0")), "0")
  })

  it("DateTimeUtc", () => {
    const format = Schema.toFormatter(Schema.DateTimeUtc)
    Assert.strictEquals(
      format(DateTime.makeUnsafe("2021-01-01T00:00:00.000Z")),
      "DateTime.Utc(2021-01-01T00:00:00.000Z)"
    )
  })

  it("TimeZoneOffset", () => {
    const format = Schema.toFormatter(Schema.TimeZoneOffset)
    Assert.strictEquals(format(DateTime.zoneMakeOffset(3 * 60 * 60 * 1000)), "+03:00")
  })

  it("TimeZoneNamed", () => {
    const format = Schema.toFormatter(Schema.TimeZoneNamed)
    Assert.strictEquals(format(DateTime.zoneMakeNamedUnsafe("Europe/London")), "Europe/London")
  })

  it("TimeZone", () => {
    const format = Schema.toFormatter(Schema.TimeZone)
    Assert.strictEquals(format(DateTime.zoneMakeOffset(3 * 60 * 60 * 1000)), "+03:00")
    Assert.strictEquals(format(DateTime.zoneMakeNamedUnsafe("Europe/London")), "Europe/London")
  })

  it("DateTimeZoned", () => {
    const format = Schema.toFormatter(Schema.DateTimeZoned)
    const zoned = DateTime.makeZonedUnsafe("2024-01-01T00:00:00.000Z", { timeZone: "Europe/London" })
    Assert.strictEquals(format(zoned), DateTime.formatIsoZoned(zoned))
  })

  it("custom class", () => {
    class A {
      constructor(readonly a: string) {}
    }
    const schema = Schema.instanceOf(A)
    const format = Schema.toFormatter(schema)
    Assert.strictEquals(format(new A("a")), `A({"a":"a"})`)
  })

  it("custom class with a toString() method", () => {
    class A {
      constructor(readonly a: string) {}
      toString() {
        return `A(${this.a})`
      }
    }
    const schema = Schema.instanceOf(A)
    const format = Schema.toFormatter(schema)
    Assert.strictEquals(format(new A("a")), `A(a)`)
  })

  describe("Annotations", () => {
    describe("overrideToFormatter", () => {
      it("String", () => {
        const schema = Schema.String.pipe(Schema.overrideToFormatter(() => (s) => s.toUpperCase()))
        const format = Schema.toFormatter(schema)
        Assert.strictEquals(format("a"), "A")
      })

      it("String & isMinLength(1)", () => {
        const schema = Schema.String.check(Schema.isMinLength(1)).pipe(
          Schema.overrideToFormatter(() => (s) => s.toUpperCase())
        )
        const format = Schema.toFormatter(schema)
        Assert.strictEquals(format("a"), "A")
      })
    })
  })

  it("should allow for ast-level overrides", () => {
    const toFormatter = <S extends Schema.Constraint>(schema: S) =>
      Schema.toFormatter(schema, {
        onBefore: (ast) => {
          if (ast._tag === "Boolean") {
            return (b: boolean) => b ? "True" : "False"
          }
        }
      })
    Assert.strictEquals(toFormatter(Schema.Boolean)(true), `True`)
    const schema = Schema.Tuple([Schema.String, Schema.Boolean])
    Assert.strictEquals(toFormatter(schema)(["a", true]), `["a", True]`)
  })
})
