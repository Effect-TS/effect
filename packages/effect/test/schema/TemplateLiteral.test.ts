import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Schema, SchemaAST, SchemaGetter, SchemaTransformation } from "effect"
import * as FlatTemplate from "effect/internal/schema/templateLiteral"

describe("TemplateLiteral", () => {
  it("uses the same snapshot for decoding and representation after the source parts change", () => {
    const parts: Array<SchemaAST.AST> = [new SchemaAST.Literal("A")]
    const schema = Schema.make<Schema.Codec<string>>(new SchemaAST.TemplateLiteral(parts))
    parts[0] = new SchemaAST.Literal("B")
    parts.push(new SchemaAST.Number())

    assert.deepStrictEqual(
      Schema.toRepresentation(schema),
      Schema.toRepresentation(Schema.TemplateLiteral(["A"]))
    )
    assert.strictEqual(Schema.decodeUnknownSync(schema)("A"), "A")
    assert.isFalse(Schema.is(schema)("B1"))
  })

  it("bounds the number of whole-prefix checks independently of the input length", () => {
    let checks = 0
    class CountedNumber extends SchemaAST.Number {
      override matchPart(input: string, options: SchemaAST.ParseOptions) {
        checks++
        return super.matchPart(input, options)
      }
    }
    const template = new SchemaAST.TemplateLiteral([new CountedNumber(), new SchemaAST.String()])
    for (const length of [8, 64, 512]) {
      checks = 0
      const input = "12" + " units".repeat(length)
      assert.strictEqual(template.matchPart(input, {}), input)
      assert.isAtMost(checks, template.parts.length * 2)
    }
  })

  it("visits each matching state at most once per character", () => {
    const template = Schema.TemplateLiteral([Schema.String, "::", Schema.Number, Schema.Number]).ast
    for (const length of [8, 64, 512]) {
      const prefix = "section::".repeat(length)
      const input = prefix + "::123"
      let visits = 0
      const steps = FlatTemplate.makeSteps(template).map((step): typeof step => (...args) => {
        visits++
        return step(...args)
      })
      assert.deepStrictEqual(FlatTemplate.segment(steps, input), [prefix, "::", "12", "3"])
      assert.isAtMost(visits, steps.length * (input.length + 1))
    }
  })

  it("bounds whole-suffix checks when the final number does not match", () => {
    let checks = 0
    class CountedNumber extends SchemaAST.Number {
      override matchPart(input: string, options: SchemaAST.ParseOptions) {
        checks++
        return super.matchPart(input, options)
      }
    }
    const template = new SchemaAST.TemplateLiteral([new SchemaAST.String(), new CountedNumber()])
    for (const length of [8, 32, 64]) {
      checks = 0
      assert.isUndefined(template.matchPart("section ".repeat(length) + "label", {}))
      assert.isAtMost(checks, 16)
    }
  })

  it("keeps numeric captures when a number node has no prefix matcher", () => {
    const number = Schema.make<Schema.Number>(Object.assign(new SchemaAST.Number(), { getPrefixEnd: undefined }))
    const parse = Schema.decodeUnknownSync(Schema.TemplateLiteralParser([number, number, Schema.String]))
    assert.deepStrictEqual(parse("12.34 kilograms per shipment"), [12.3, 4, " kilograms per shipment"])
  })

  it("uses the same numeric splits when selecting record keys", () => {
    const key = Schema.TemplateLiteral(["v", Schema.Number, Schema.Number])
    const decode = Schema.decodeUnknownSync(Schema.Record(key, Schema.String))
    const selected = { v12: "first", "v.3-4e+02": "second" }
    assert.deepStrictEqual(decode({ ...selected, v1: false }), selected)
  })

  it("constructs empty enum parts but matches no strings", () => {
    const schema = Schema.TemplateLiteral([Schema.Enum({})])
    for (const input of ["", "task", "1"]) {
      assert.isFalse(Schema.is(schema)(input))
    }
  })

  it("matches empty-string enum members before a separator", () => {
    const schema = Schema.TemplateLiteral([Schema.Enum({ Empty: "", Task: "task" }), "_", Schema.String])
    assert.isTrue(Schema.is(schema)("_build"))
    assert.isTrue(Schema.is(schema)("task_build"))
    assert.isFalse(Schema.is(schema)("other_build"))
  })

  it("does not expand shared subtemplates during construction", () => {
    let visits = 0
    let part: SchemaAST.AST = new Proxy(new SchemaAST.String(), {
      get(target, property, receiver) {
        if (property === "encoding") visits++
        return Reflect.get(target, property, receiver)
      }
    })
    const depth = 20
    for (let level = 0; level < depth; level++) {
      part = new SchemaAST.TemplateLiteral([part, part])
    }
    assert.isAtMost(visits, depth)
  })

  it("rejects codecs at construction, including transformations between equal types", () => {
    for (
      const part of [
        Schema.BooleanFromBit,
        Schema.FiniteFromString,
        Schema.String.pipe(Schema.decode(SchemaTransformation.snakeToCamel()))
      ]
    ) {
      assert.throws(
        () => Schema.TemplateLiteral([part]),
        "TemplateLiteral parts cannot have an encoding at parts[0]"
      )
      assert.throws(
        () => new SchemaAST.TemplateLiteral([part.ast]),
        "TemplateLiteral parts cannot have an encoding at parts[0]"
      )
    }
  })

  it("rejects codecs inside nested unions", () => {
    const part = Schema.Union([
      Schema.String,
      Schema.Union([Schema.Number, Schema.BooleanFromBit])
    ])
    assert.throws(
      () => Schema.TemplateLiteral(["prefix", part]),
      "TemplateLiteral parts cannot have an encoding at parts[1].types[1].types[1]"
    )
  })

  it("rejects a transformed nested template", () => {
    const part = Schema.TemplateLiteral([Schema.String]).pipe(
      Schema.decode(SchemaTransformation.snakeToCamel())
    )
    assert.throws(
      () => Schema.TemplateLiteral([part]),
      "TemplateLiteral parts cannot have an encoding at parts[0]"
    )
  })

  it.effect("supports branded parts, checks, and explicit projections", () =>
    Effect.gen(function*() {
      const schema = Schema.TemplateLiteral([
        Schema.NonEmptyString.pipe(Schema.brand("Prefix")),
        ":",
        Schema.Int.check(Schema.isGreaterThan(0))
      ])
      assert.strictEqual(yield* Schema.decodeEffect(schema)("a:1"), "a:1")
      assert.isFalse(Schema.is(schema)(":1"))
      assert.isFalse(Schema.is(schema)("a:0"))

      const bits = Schema.TemplateLiteral([Schema.toEncoded(Schema.BooleanFromBit)])
      assert.isTrue(Schema.is(bits)("0"))
      assert.isTrue(Schema.is(bits)("1"))
      assert.isFalse(Schema.is(bits)("true"))
    }))
})

describe("TemplateLiteralParser", () => {
  it("keeps every fixed prefix part when a longer unit requires the fallback", () => {
    const parse = Schema.decodeUnknownSync(
      Schema.TemplateLiteralParser(["📦", "", "weight/", Schema.Number, Schema.String])
    )
    assert.deepStrictEqual(parse("📦weight/12.5 kilograms per shipment"), [
      "📦",
      "",
      "weight/",
      12.5,
      " kilograms per shipment"
    ])
  })

  it("keeps the longest string capture that leaves room for every separator", () => {
    const parse = Schema.decodeUnknownSync(
      Schema.TemplateLiteralParser([Schema.String, "::", Schema.String, "", "::end", Schema.String])
    )
    assert.deepStrictEqual(parse("notes:::draft:::end::archive"), ["notes:", "::", "draft:", "", "::end", "::archive"])
    assert.deepStrictEqual(parse("::::end"), ["", "::", "", "", "::end", ""])
  })

  it("keeps the longest valid split at each part", () => {
    const parse = Schema.decodeUnknownSync(
      Schema.TemplateLiteralParser([Schema.String, "", "::", Schema.Number, Schema.Number])
    )
    assert.deepStrictEqual(parse("🌐::label\n::12.34"), ["🌐::label\n", "", "::", 12.3, 4])
    assert.deepStrictEqual(parse("::+.5-2E+03"), ["", "", "::", 0.5, -2000])
  })

  it("agrees with checked parts on numeric spellings and ambiguous splits", () => {
    // An always-passing check gives the same language through the general matcher.
    const checkedNumber = Schema.Number.check(Schema.makeFilter(() => true))
    const parse = (number: typeof Schema.Number) =>
      Schema.decodeUnknownOption(Schema.TemplateLiteralParser([number, number, Schema.String]))
    const flat = parse(Schema.Number)
    const general = parse(checkedNumber)
    const single = Schema.TemplateLiteral([Schema.Number]).ast
    const numbers = ["0", "12", "-0", "+.5", "1.25", "2e3", "2E-3", "1e+2", "1e309"]
    const otherSpellings = ["", "1.", "1e", "0x1", "Infinity", "NaN", "∞", "\n"]
    const spellings = [...numbers, ...otherSpellings]
    for (const first of spellings) {
      for (const second of spellings) {
        const input = first + second
        const matched = Schema.Number.ast.matchPart(input, {}) !== undefined
        assert.deepStrictEqual(
          FlatTemplate.segment(FlatTemplate.makeSteps(single), input),
          matched ? [input] : undefined,
          JSON.stringify(input)
        )
        assert.deepStrictEqual(flat(input), general(input), JSON.stringify(input))
      }
    }
  })

  it.effect.each(
    [
      { Numeric: 1, Text: "1" },
      { Text: "1", Numeric: 1 }
    ] as const
  )("uses enum string conversion for colliding members %#", (members) =>
    Effect.gen(function*() {
      const member = Schema.Enum(members)
      const schema = Schema.TemplateLiteralParser([member])
      const expected = yield* Schema.decodeEffect(Schema.toCodecStringTree(member))("1")

      assert.isTrue(Schema.is(Schema.TemplateLiteral([member]))("1"))
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)("1"), [expected])
      assert.strictEqual(yield* Schema.encodeEffect(schema)([1]), "1")
      assert.strictEqual(yield* Schema.encodeEffect(schema)(["1"]), "1")
    }))

  it.effect("constructs empty enum parts but fails to decode strings", () =>
    Effect.gen(function*() {
      const schema = Schema.TemplateLiteralParser([Schema.Enum({})])
      for (const input of ["", "task", "1"]) {
        assert.strictEqual((yield* Effect.result(Schema.decodeUnknownEffect(schema)(input)))._tag, "Failure")
      }
    }))

  it.effect("decodes and encodes empty-string enum members before a separator", () =>
    Effect.gen(function*() {
      const schema = Schema.TemplateLiteralParser([Schema.Enum({ Empty: "", Task: "task" }), "_", Schema.String])
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)("_build"), ["", "_", "build"])
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)("task_build"), ["task", "_", "build"])
      assert.strictEqual(yield* Schema.encodeEffect(schema)(["", "_", "build"]), "_build")
    }))

  it.effect("transforms a template into a tuple and encodes transformed parts", () =>
    Effect.gen(function*() {
      const schema = Schema.TemplateLiteralParser(["bit:", Schema.BooleanFromBit])
      const encoded = Schema.toEncoded(schema)
      assert.strictEqual(encoded.ast._tag, "TemplateLiteral")
      assert.isTrue(Schema.is(encoded)("bit:1"))
      assert.isFalse(Schema.is(encoded)("bit:true"))
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)("bit:1"), ["bit:", true])
      assert.strictEqual(yield* Schema.encodeEffect(schema)(["bit:", false]), "bit:0")
      assert.strictEqual((yield* Effect.result(Schema.decodeUnknownEffect(schema)("bit:true")))._tag, "Failure")
    }))

  it.effect("preserves decoded checks and supports decode-only parts", () =>
    Effect.gen(function*() {
      const part = Schema.Literals([0, 1]).pipe(Schema.decodeTo(
        Schema.Boolean.check(Schema.makeFilter((value) => value)),
        {
          decode: SchemaGetter.transform((value) => value === 1),
          encode: SchemaGetter.forbiddenEncoding
        }
      ))
      const schema = Schema.TemplateLiteralParser([part])
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)("1"), [true])
      assert.strictEqual((yield* Effect.result(Schema.decodeEffect(schema)("0")))._tag, "Failure")
      assert.strictEqual((yield* Effect.result(Schema.encodeEffect(schema)([true])))._tag, "Failure")
    }))

  it.effect("preserves string coercion for transformed numeric parts", () =>
    Effect.gen(function*() {
      const schema = Schema.TemplateLiteralParser(["a", Schema.FiniteFromString])
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)("a"), ["a", 0])
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)("a1"), ["a", 1])
      assert.strictEqual((yield* Effect.result(Schema.decodeEffect(schema)("ab")))._tag, "Failure")
    }))

  it.effect("enforces oneOf after decoding overlapping encoded members", () =>
    Effect.gen(function*() {
      const part = Schema.Union([
        Schema.String.pipe(Schema.decodeTo(Schema.Literal("a"))),
        Schema.String.pipe(Schema.decodeTo(Schema.Literal("b")))
      ], { mode: "oneOf" })
      const schema = Schema.TemplateLiteralParser([part])
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)("a"), ["a"])
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)("b"), ["b"])
      assert.strictEqual((yield* Effect.result(Schema.decodeEffect(schema)("c")))._tag, "Failure")
      assert.strictEqual(yield* Schema.encodeEffect(schema)(["a"]), "a")

      const ambiguous = Schema.TemplateLiteralParser([
        Schema.Union([Schema.String, Schema.Number], { mode: "oneOf" })
      ])
      assert.strictEqual((yield* Effect.result(Schema.decodeEffect(ambiguous)("1")))._tag, "Failure")
      assert.strictEqual(yield* Schema.encodeEffect(ambiguous)(["1"]), "1")
    }))

  it.effect("preserves shared unions when normalizing encoded parts", () =>
    Effect.gen(function*() {
      let part: Schema.Codec<"a" | "b", string> = Schema.Union([
        Schema.String.pipe(Schema.decodeTo(Schema.Literal("a"))),
        Schema.String.pipe(Schema.decodeTo(Schema.Literal("b")))
      ], { mode: "oneOf" })
      const depth = 12
      for (let level = 0; level < depth; level++) {
        part = Schema.Union([part, part])
      }
      const schema = Schema.TemplateLiteralParser([part, ":", part])
      const source = Schema.toEncoded(schema).ast
      if (source._tag !== "TemplateLiteral") return assert.fail("Expected a TemplateLiteral source")
      assert.isTrue(source.parts[0] === source.parts[2])
      let current = source.parts[0]
      for (let level = 0; level < depth; level++) {
        if (current._tag !== "Union") return assert.fail("Expected a Union part")
        assert.isTrue(current.types[0] === current.types[1])
        current = current.types[0]
      }
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)("a:b"), ["a", ":", "b"])
      assert.strictEqual(yield* Schema.encodeEffect(schema)(["b", ":", "a"]), "b:a")
    }))

  it.effect("keeps greedy segmentation without requiring tuple round-trips", () =>
    Effect.gen(function*() {
      const schema = Schema.TemplateLiteralParser([Schema.String, ":", Schema.String])
      const encoded = yield* Schema.encodeEffect(schema)(["a", ":", "b:c"])
      assert.strictEqual(encoded, "a:b:c")
      assert.deepStrictEqual(yield* Schema.decodeEffect(schema)(encoded), ["a:b", ":", "c"])
    }))

  it.effect("uses separate decoding and encoding services", () =>
    Effect.gen(function*() {
      class DecodeScale extends Context.Service<DecodeScale, number>()("TemplateLiteral/DecodeScale") {}
      class EncodeScale extends Context.Service<EncodeScale, number>()("TemplateLiteral/EncodeScale") {}
      const part = Schema.Number.pipe(Schema.decode({
        decode: SchemaGetter.transformEffect((value) => Effect.map(DecodeScale, (scale) => value * scale)),
        encode: SchemaGetter.transformEffect((value) => Effect.map(EncodeScale, (scale) => value / scale))
      }))
      const schema = Schema.TemplateLiteralParser(["value:", part])
      assert.deepStrictEqual(
        yield* Schema.decodeEffect(schema)("value:2").pipe(Effect.provideService(DecodeScale, 3)),
        ["value:", 6]
      )
      assert.strictEqual(
        yield* Schema.encodeEffect(schema)(["value:", 6]).pipe(Effect.provideService(EncodeScale, 2)),
        "value:3"
      )
    }))
})
