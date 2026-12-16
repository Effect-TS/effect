import { describe, it, vi } from "@effect/vitest"
import { Effect, Schema, SchemaAST, SchemaParser } from "effect"
import { SchemaCompiler, SchemaJITCompiler } from "effect/schema"
import { Assert } from "effect/testing"

describe("SchemaCompiler", () => {
  it("resolves a type guard on first invocation", () => {
    const schema = Schema.String.annotate({ title: "lazy type guard" })
    const ast = SchemaAST.toType(schema.ast)
    const guard = SchemaParser.is(schema)
    let calls = 0

    SchemaCompiler.set(ast, {
      is: () => {
        calls++
        return true
      },
      decodeEffect: Effect.succeed
    })

    Assert.isTrue(guard(1))
    Assert.isTrue(guard(2))
    Assert.strictEquals(calls, 2)

    SchemaCompiler.set(ast, {
      is: () => false,
      decodeEffect: Effect.succeed
    })

    Assert.isTrue(guard(3))
    Assert.isFalse(SchemaParser.is(schema)(3))
    Assert.strictEquals(calls, 3)
  })

  it("reuses interpreted candidates inside a selectively compiled Union", () => {
    const child = Schema.String.annotate({ title: "interpreted Union candidate" })
    const schema = Schema.Union([child, Schema.Number])
    const initialize = vi.spyOn(child.ast, "getParser")
    try {
      SchemaJITCompiler.enable(schema.ast)
      const make = SchemaParser.make(schema)
      Assert.strictEquals(make("first"), "first")
      Assert.strictEquals(make("second"), "second")
      Assert.strictEquals(initialize.mock.calls.length, 1)
    } finally {
      initialize.mockRestore()
    }
  })

  it("retains a resolved Union member parser after replacement", () => {
    const child = Schema.String.annotate({ title: "resolved Union candidate" })
    const decode = SchemaParser.decodeUnknownSync(Schema.Union([child, Schema.Number]))

    Assert.strictEquals(decode("original"), "original")

    SchemaCompiler.set(child.ast, {
      decode: () => "replacement",
      decodeEffect: () => Effect.succeed("replacement")
    })

    Assert.strictEquals(decode("cached"), "cached")
    Assert.strictEquals(SchemaParser.decodeUnknownSync(child)("new consumer"), "replacement")
  })

  it("uses a replacement for an unresolved Union member", () => {
    const child = Schema.String.annotate({ title: "unresolved Union candidate" })
    const decode = SchemaParser.decodeUnknownSync(Schema.Union([Schema.Number, child]))

    Assert.strictEquals(decode(1), 1)

    SchemaCompiler.set(child.ast, {
      decode: () => "replacement",
      decodeEffect: () => Effect.succeed("replacement")
    })

    Assert.strictEquals(decode("first visit"), "replacement")
  })

  it("installs a decoder in the shared registry", () => {
    const schema = Schema.Struct({ value: Schema.String })
    const early = SchemaParser.decodeUnknownSync(schema)
    Assert.equals(early({ value: "interpreted" }), { value: "interpreted" })

    let decodes = 0
    SchemaCompiler.set(schema.ast, {
      is: () => true,
      decode: (_input, options) =>
        options.reportInput === true
          ? { value: "compiled" }
          : SchemaCompiler.invalid,
      decodeEffect: () => {
        decodes++
        return Effect.succeed({ value: "detailed" })
      }
    })

    const late = SchemaParser.decodeUnknownSync(schema)
    Assert.equals(late({ value: 1 }, { reportInput: true }), { value: "compiled" })
    Assert.equals(late({ value: 1 }), { value: "detailed" })
    Assert.strictEquals(decodes, 1)

    // Parsers that resolved the old entry before set keep using it.
    Assert.equals(early({ value: "interpreted" }), { value: "interpreted" })
  })

  it("uses is only for type guards", () => {
    const schema = Schema.Struct({ value: Schema.String })
    let validations = 0
    SchemaCompiler.set(schema.ast, {
      is: (input, options) => {
        Assert.strictEquals(options, SchemaAST.defaultParseOptions)
        return (input as { readonly value?: unknown }).value === "accepted"
      },
      decode: (input) => {
        validations++
        return input
      },
      decodeEffect: Effect.succeed
    })

    Assert.isTrue(SchemaParser.is(schema)({ value: "accepted" }))
    Assert.isFalse(SchemaParser.is(schema)({ value: "rejected" }))
    Assert.equals(SchemaParser.decodeUnknownSync(schema)({ value: "decoded" }), { value: "decoded" })
    Assert.strictEquals(validations, 1)
  })

  it("retains one resolved entry across sync option paths", () => {
    for (const direction of ["decode", "encode"]) {
      for (const firstOptions of [undefined, { reportInput: true }]) {
        const schema = Schema.Struct({ value: Schema.String })
        const makeSync = () =>
          direction === "decode"
            ? SchemaParser.decodeUnknownSync(schema)
            : SchemaParser.encodeUnknownSync(schema)
        const decode = makeSync()
        const input = { value: "original" }
        Assert.equals(decode(input, firstOptions), input)

        SchemaCompiler.set(schema.ast, {
          decode: () => ({ value: "replacement" }),
          decodeEffect: () => Effect.succeed({ value: "replacement" })
        })

        Assert.equals(decode(input), input)
        Assert.equals(decode(input, { reportInput: true }), input)
        Assert.equals(makeSync()(input), { value: "replacement" })
      }
    }
  })

  it("does not resolve child operations until the child is parsed", () => {
    const child = Schema.String.annotate({ title: "lazy child" })
    let reads = 0
    SchemaCompiler.set(child.ast, {
      get decode() {
        reads++
        return undefined
      },
      get decodeEffect() {
        reads++
        return Effect.succeed
      }
    })
    const schema = Schema.Struct({ first: Schema.Number, child })
    const decode = SchemaParser.decodeUnknownSync(schema)
    Assert.throws(() => decode({ first: "invalid", child: "unreached" }))
    Assert.strictEquals(reads, 0)
    Assert.equals(decode({ first: 1, child: "reached" }), { first: 1, child: "reached" })
    Assert.strictEquals(reads, 2)
    Assert.equals(decode({ first: 2, child: "cached" }), { first: 2, child: "cached" })
    Assert.strictEquals(reads, 2)
  })

  it("uses an installed child decoder from an interpreted Array", () => {
    const child = Schema.String.annotate({ title: "installed array child" })
    SchemaCompiler.set(child.ast, {
      decode: (input) => typeof input === "string" ? `${input}!` : SchemaCompiler.invalid,
      decodeEffect: (input) => Effect.succeed(`${input}!`)
    })

    Assert.equals(
      SchemaParser.decodeUnknownSync(Schema.Array(child))(["a"]),
      ["a!"]
    )
  })

  it("exposes the canonical missing value to installed decoders", () => {
    const schema = Schema.Struct({ value: Schema.optionalKey(Schema.String) })
    Assert.ok(schema.ast._tag === "Objects")
    const value = schema.ast.propertySignatures[0].type
    let sawMissing = false
    SchemaCompiler.set(value, {
      decode: (input) => typeof input === "string" ? input : SchemaCompiler.invalid,
      decodeEffect: (input) => {
        sawMissing = input === SchemaCompiler.missing
        return Effect.succeed(input)
      }
    })

    Assert.equals(SchemaParser.decodeUnknownSync(schema)({}), {})
    Assert.strictEquals(sawMissing, true)
  })

  it("installs encoders on the flipped AST", () => {
    const schema = Schema.FiniteFromString.annotate({ title: "installed encoder" })
    SchemaCompiler.set(SchemaAST.flip(schema.ast), {
      decode: () => "aot",
      decodeEffect: () => Effect.succeed("detailed")
    })

    Assert.strictEquals(SchemaParser.encodeUnknownSync(schema)(1), "aot")
  })
})

describe("SchemaJITCompiler", () => {
  it("reuses option-independent generated functions for explicit options", () => {
    const schema = Schema.Struct({ nested: Schema.Struct({ value: Schema.String }) })
    const input = { nested: { value: "valid" } }
    const Function = globalThis.Function
    let constructions = 0
    try {
      globalThis.Function = ((...args: ReadonlyArray<string>) => {
        constructions++
        return Function(...args)
      }) as FunctionConstructor

      SchemaJITCompiler.enable(schema.ast)
      const decode = SchemaParser.decodeUnknownSync(schema)
      Assert.equals(decode(input), input)
      Assert.isTrue(SchemaParser.is(schema)(input))
      const initialized = constructions
      Assert.ok(initialized > 1)
      for (const options of [{}, { reportInput: true }, { errors: "all" }, { disableChecks: true }] as const) {
        Assert.equals(decode(input, options), input)
        Assert.isTrue(SchemaParser.is(schema)(input))
        Assert.strictEquals(constructions, initialized)
      }
    } finally {
      globalThis.Function = Function
    }
  })

  it("keeps generated operations lazy", () => {
    const schema = Schema.Struct({ value: Schema.String })
    const Function = globalThis.Function
    let constructions = 0
    try {
      globalThis.Function = ((...args: ReadonlyArray<string>) => {
        constructions++
        return Function(...args)
      }) as FunctionConstructor

      SchemaJITCompiler.enable(schema.ast)
      Assert.strictEquals(constructions, 1)
      Assert.equals(SchemaParser.decodeUnknownSync(schema)({ value: "valid" }), { value: "valid" })
      Assert.ok(constructions > 1)
    } finally {
      globalThis.Function = Function
    }
  })

  it("replaces only the selected AST and leaves resolved parsers intact", () => {
    const selected = Schema.Struct({ value: Schema.String })
    const untouched = Schema.Struct({ value: Schema.String })
    const early = SchemaParser.decodeUnknownSync(selected)
    Assert.equals(early({ value: "valid" }), { value: "valid" })

    SchemaJITCompiler.enable(selected.ast)

    let earlyReads = 0
    Assert.throws(() =>
      early({
        get value() {
          earlyReads++
          return 1
        }
      })
    )
    Assert.strictEquals(earlyReads, 1)

    let selectedReads = 0
    Assert.throws(() =>
      SchemaParser.decodeUnknownSync(selected)({
        get value() {
          selectedReads++
          return 1
        }
      })
    )
    Assert.strictEquals(selectedReads, 2)

    let untouchedReads = 0
    Assert.throws(() =>
      SchemaParser.decodeUnknownSync(untouched)({
        get value() {
          untouchedReads++
          return 1
        }
      })
    )
    Assert.strictEquals(untouchedReads, 1)
  })

  it("compiles descendants through an unsupported lazy root", () => {
    const child = Schema.Struct({ value: Schema.String })
    const schema = Schema.suspend(() => child)
    SchemaJITCompiler.enable(schema.ast)

    let reads = 0
    Assert.throws(() =>
      SchemaParser.decodeUnknownSync(schema)({
        get value() {
          reads++
          return 1
        }
      })
    )
    Assert.strictEquals(reads, 2)
  })

  it("prepares declaration type parameters with the selective compiler on first use", () => {
    const child = Schema.Struct({ value: Schema.String })
    const schema = Schema.ReadonlySet(child)
    SchemaJITCompiler.enable(schema.ast)
    const decode = SchemaParser.decodeUnknownSync(schema)
    Assert.equals(decode(new Set([{ value: "a", extra: true }])), new Set([{ value: "a" }]))
    Assert.throws(() => decode(new Set([{ value: 1 }])))
  })

  it("does not initialize unused declaration type parameter operations", () => {
    const child = Schema.Struct({ value: Schema.String })
    let reads = 0
    SchemaCompiler.set(child.ast, {
      get decode() {
        reads++
        return undefined
      },
      get decodeEffect() {
        reads++
        return Effect.succeed
      }
    })
    const schema = Schema.ReadonlySet(child)
    SchemaJITCompiler.enable(schema.ast)
    const decode = SchemaParser.decodeUnknownSync(schema)
    Assert.strictEquals(reads, 0)
    Assert.equals(decode(new Set()), new Set())
    Assert.strictEquals(reads, 0)
    Assert.equals(decode(new Set([{ value: "a" }])), new Set([{ value: "a" }]))
    Assert.strictEquals(reads, 2)
  })

  it("preserves an installed decoder when dynamic code generation is unavailable", () => {
    const schema = Schema.Struct({ value: Schema.String })
    SchemaCompiler.set(schema.ast, {
      decode: () => ({ value: "installed" }),
      decodeEffect: () => Effect.succeed({ value: "installed" })
    })
    const Function = globalThis.Function
    try {
      globalThis.Function = (() => {
        throw new Error("dynamic function generation unavailable")
      }) as any
      SchemaJITCompiler.enable(schema.ast)
    } finally {
      globalThis.Function = Function
    }

    Assert.equals(SchemaParser.decodeUnknownSync(schema)({ value: 1 }), { value: "installed" })
  })
})
