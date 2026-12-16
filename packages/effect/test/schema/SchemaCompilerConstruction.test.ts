import { describe, it, vi } from "@effect/vitest"
import { Effect, Schema, SchemaAST, SchemaParser } from "effect"
import * as Codegen from "effect/internal/schema/codegen"
import * as Registry from "effect/internal/schema/compilerRegistry"
import { SchemaCompiler, SchemaJITCompiler } from "effect/schema"
import { Assert } from "effect/testing"
import { constructionCases, constructionEvents, constructionOptions } from "./fixtures/construction.ts"

describe("Schema compiler construction", { concurrent: false }, () => {
  it("uses an installed constructor for Class.make without reinitializing it", () => {
    class C extends Schema.Class<C>("C")({ value: Schema.String }) {}
    const instance = new C({ value: "installed" })
    let reads = 0
    SchemaCompiler.set(SchemaAST.toType(C.ast), {
      decodeEffect: Effect.succeed,
      get makeEffect() {
        reads++
        return () => Effect.succeed(instance)
      }
    })

    Assert.strictEquals(C.make({ value: "input" }), instance)
    Assert.strictEquals(C.make({ value: "another input" }), instance)
    Assert.strictEquals(reads, 1)
  })

  it("uses an installed synchronous constructor for Class.make without resolving makeEffect", () => {
    class C extends Schema.Class<C>("C")({ value: Schema.String }) {}
    const instance = new C({ value: "installed" })
    SchemaCompiler.set(SchemaAST.toType(C.ast), {
      decodeEffect: Effect.succeed,
      make: () => instance,
      get makeEffect(): SchemaCompiler.MakeEffect {
        throw new Error("unused detailed constructor")
      }
    })

    Assert.strictEquals(C.make({ value: "input" }), instance)
  })

  it("constructs and validates class fields with selective compilation", () => {
    class C extends Schema.Class<C>("C")({ value: Schema.String }) {}
    SchemaJITCompiler.enable(SchemaAST.toType(C.ast))

    Assert.equals(C.make({ value: "input" }), new C({ value: "input" }))
    Assert.throws(() => C.make({ value: 1 } as never))
  })

  it("keeps the caller and honors a custom child constructor for an interpreted class", () => {
    class E extends Schema.TaggedError<E>()("E", { message: Schema.String }) {}
    Registry.set(SchemaAST.toType(E.ast), undefined, (child) =>
      Registry.set(child, {
        makeEffect: () => Effect.succeed({ _tag: "E", message: "custom child constructor" })
      }))
    const limit = Error.stackTraceLimit
    Error.stackTraceLimit = 10
    try {
      // Not a tail call: JavaScriptCore (Bun) drops tail-calling frames.
      const makeErrorAtCallsite = () => {
        const error = E.make({ message: "failure" })
        return error
      }
      const error = makeErrorAtCallsite()
      Assert.includes(error.stack!, "makeErrorAtCallsite")
      Assert.strictEquals(error.message, "custom child constructor")
    } finally {
      Error.stackTraceLimit = limit
    }
  })

  for (const registration of ["decoder", "compiler"] as const) {
    it.effect(`keeps the caller with a ${registration} that has no constructor operations`, () =>
      Effect.gen(function*() {
        class E extends Schema.TaggedError<E>()("E", { message: Schema.String }) {}
        const ast = SchemaAST.toType(E.ast)
        let reads = 0
        const decoder: SchemaCompiler.CompiledDecoder = Object.freeze({
          decodeEffect: Effect.succeed,
          get makeEffect(): SchemaCompiler.MakeEffect | undefined {
            Assert.strictEquals<unknown>(this, decoder)
            reads++
            return undefined
          }
        })
        if (registration === "decoder") {
          SchemaCompiler.set(ast, decoder)
        } else {
          Registry.setCompiler(ast, (_ast, _resolve, operation) => decoder[operation])
        }
        Assert.strictEquals(reads, 0)
        const limit = Error.stackTraceLimit
        Error.stackTraceLimit = 10
        try {
          // Keep the caller frame under JavaScriptCore tail-call optimization.
          const makeErrorAtCallsite = () => {
            const error = E.make({ message: "failure" })
            return error
          }
          Assert.includes(makeErrorAtCallsite().stack!, "makeErrorAtCallsite")
          Assert.includes(makeErrorAtCallsite().stack!, "makeErrorAtCallsite")
        } finally {
          Error.stackTraceLimit = limit
        }
        Assert.strictEquals((yield* E.makeEffect({ message: "failure" })).message, "failure")
        Assert.strictEquals(reads, 1)
      }))
  }

  it.effect("initializes and caches makers on first access", () =>
    Effect.gen(function*() {
      const schema = Schema.Struct({ value: Schema.NumberFromString })
      Assert.isFalse(Object.hasOwn(schema, "make"))
      Assert.isFalse(Object.hasOwn(schema, "makeEffect"))
      Assert.isFalse(Object.hasOwn(schema, "makeOption"))

      const { make, makeEffect, makeOption } = schema
      Assert.strictEquals(schema.make, make)
      Assert.strictEquals(schema.makeEffect, makeEffect)
      Assert.strictEquals(schema.makeOption, makeOption)
      Assert.equals(make({ value: 0 }), { value: 0 })
      Assert.equals(yield* makeEffect({ value: 1 }), { value: 1 })
      Assert.some(makeOption({ value: 2 }), { value: 2 })
    }))

  it.effect("matches interpreted construction, effects and options", () =>
    Effect.gen(function*() {
      const fixtures = Object.entries(constructionCases)
      const snapshot = Effect.fnUntraced(function*(fixture: typeof fixtures[number][1]) {
        const out = []
        const make = SchemaParser.makeEffect(fixture.schema)
        for (const parseOptions of constructionOptions) {
          for (const input of fixture.inputs) {
            constructionEvents.length = 0
            const result = yield* Effect.result(make(input as never, { parseOptions }))
            out.push({ result, events: [...constructionEvents] })
          }
        }
        return out
      })
      // Capture every interpreted result before installing shared child ASTs.
      const interpreted = yield* Effect.forEach(fixtures, ([, fixture]) => snapshot(fixture))
      for (const [index, [name, fixture]] of fixtures.entries()) {
        SchemaJITCompiler.enable(SchemaAST.toType(fixture.schema.ast))
        Assert.equals(yield* snapshot(fixture), interpreted[index], name)
      }
    }))

  it("keeps selective compilation below an interpreted Suspend", () => {
    let forced = 0
    const child = Schema.Struct({ value: Schema.String })
    const schema = Schema.suspend(() => {
      forced++
      return child
    })
    SchemaJITCompiler.enable(SchemaAST.toType(schema.ast))
    Assert.strictEquals(forced, 0)
    Assert.equals(SchemaParser.make(schema)({ value: "a" }), { value: "a" })
    Assert.strictEquals(forced, 1)
  })

  it("compiles only the raw constructor when construction succeeds", () => {
    const schema = Schema.Struct({ a: Schema.String })
    const emit = vi.spyOn(Codegen, "generate")
    try {
      SchemaJITCompiler.enable(schema.ast)
      Assert.equals(SchemaParser.make(schema)({ a: "a" }), { a: "a" })
      Assert.strictEquals(
        emit.mock.calls.filter(([, operation]) => operation === "decode" || operation === "is").length,
        0
      )
      Assert.strictEquals(emit.mock.calls.filter(([, operation]) => operation === "make").length, 1)
      Assert.strictEquals(emit.mock.calls.filter(([, operation]) => operation === "makeEffect").length, 0)
    } finally {
      emit.mockRestore()
    }
  })

  it("does not compile construction when only decoding is used", () => {
    const schema = Schema.Struct({ a: Schema.String })
    const emit = vi.spyOn(Codegen, "generate")
    try {
      SchemaJITCompiler.enable(schema.ast)
      Assert.equals(SchemaParser.decodeUnknownSync(schema)({ a: "a" }), { a: "a" })
      Assert.strictEquals(emit.mock.calls.filter(([, operation]) => operation === "makeEffect").length, 0)
      Assert.equals(SchemaParser.make(schema)({ a: "a" }), { a: "a" })
      Assert.strictEquals(emit.mock.calls.filter(([, operation]) => operation === "make").length, 1)
      Assert.strictEquals(emit.mock.calls.filter(([, operation]) => operation === "makeEffect").length, 0)
    } finally {
      emit.mockRestore()
    }
  })

  for (const compiled of [false, true]) {
    it(`initializes only reached constructor children, compiled=${compiled}`, () => {
      const child = Schema.String.annotate({ title: "lazy constructor child" })
      let reads = 0
      const decoder: SchemaCompiler.CompiledDecoder = Object.freeze({
        decodeEffect: Effect.succeed,
        get makeEffect() {
          Assert.strictEquals<unknown>(this, decoder)
          reads++
          return Effect.succeed
        }
      })
      SchemaCompiler.set(child.ast, decoder)
      const schema = Schema.Struct({ first: Schema.Number, child })
      if (compiled) SchemaJITCompiler.enable(schema.ast)
      const make = SchemaParser.make(schema)
      Assert.throws(() => make({ first: "invalid", child: "unreached" } as never))
      Assert.strictEquals(reads, 0)
      Assert.equals(make({ first: 1, child: "a" }), { first: 1, child: "a" })
      Assert.equals(make({ first: 2, child: "b" }), { first: 2, child: "b" })
      Assert.strictEquals(reads, 1)
    })
  }

  it("prepares selective Declaration parameters for public decoders in the callback", () => {
    const child = Schema.Struct({ value: Schema.String })
    const schema = Schema.ReadonlySet(child)
    SchemaJITCompiler.enable(SchemaAST.toType(schema.ast))
    Assert.equals(SchemaParser.make(schema)(new Set([{ value: "a" }])), new Set([{ value: "a" }]))
    Assert.strictEquals(Registry.resolve(child.ast).compiled !== undefined, true)
  })

  it("does not restart a parent if compilation fails after a default", () => {
    let defaults = 0
    const child = Schema.Struct({ value: Schema.String })
    const schema = Schema.Struct({
      child: child.pipe(Schema.withConstructorDefault(Effect.sync(() => {
        defaults++
        return { value: "default" }
      })))
    })
    const childAST = schema.fields.child.ast
    const emit = Codegen.generate
    const failure = vi.spyOn(Codegen, "generate").mockImplementation((ast, operation) => {
      if (ast === childAST && operation === "makeEffect") {
        Assert.strictEquals(defaults, 1)
        throw new Error("child compile failed")
      }
      return emit(ast, operation)
    })
    try {
      SchemaJITCompiler.enable(schema.ast)
      Assert.equals(SchemaParser.make(schema)({}), { child: { value: "default" } })
      Assert.strictEquals(defaults, 1)
    } finally {
      failure.mockRestore()
    }
  })

  for (const operation of ["make", "decode"] as const) {
    it(`keeps the other operation compiled after ${operation} compilation fails`, () => {
      const schema = Schema.Struct({ a: Schema.String })
      SchemaJITCompiler.enable(schema.ast)
      const generate = Codegen.generate
      const failed = vi.spyOn(Codegen, "generate").mockImplementation((ast, key) => {
        if (ast === schema.ast && key === (operation === "make" ? "make" : "decode")) {
          throw new Error("compile failed")
        }
        return generate(ast, key)
      })
      try {
        const first = operation === "make" ? SchemaParser.make(schema) : SchemaParser.decodeUnknownSync(schema)
        Assert.equals(first({ a: "a" }), { a: "a" })
        const second = operation === "make" ? SchemaParser.decodeUnknownSync(schema) : SchemaParser.make(schema)
        Assert.equals(second({ a: "a" }), { a: "a" })
        Assert.ok(
          failed.mock.calls.some(([ast, key]) =>
            ast === schema.ast && key === (operation === "make" ? "decode" : "make")
          )
        )
      } finally {
        failed.mockRestore()
      }
    })
  }
  it("resolves installed construction lazily and independently from decoding", () => {
    const schema = Schema.Struct({ a: Schema.String })
    let reads = 0
    let calls = 0
    SchemaCompiler.set(schema.ast, {
      get decodeEffect(): SchemaCompiler.DecodeEffect {
        throw new Error("unused decoder")
      },
      get decode(): SchemaCompiler.Decode {
        throw new Error("unused fast decoder")
      },
      get is(): SchemaCompiler.Is {
        throw new Error("unused guard")
      },
      get makeEffect() {
        reads++
        return (input: unknown) => {
          calls++
          return Effect.succeed(input)
        }
      }
    })
    const make = SchemaParser.make(schema)
    Assert.strictEquals(reads, 0)
    Assert.equals(make({ a: "a" }), { a: "a" })
    Assert.equals(SchemaParser.make(schema)({ a: "b" }), { a: "b" })
    Assert.strictEquals(reads, 1)
    Assert.strictEquals(calls, 2)
  })

  it("uses an installed synchronous constructor without resolving makeEffect", () => {
    const schema = Schema.Struct({ a: Schema.String })
    let calls = 0
    SchemaCompiler.set(schema.ast, {
      decodeEffect: Effect.succeed,
      make: (input, options) => {
        calls++
        Assert.strictEquals(options, SchemaAST.defaultParseOptions)
        return { a: `${(input as { readonly a: string }).a}!` }
      },
      get makeEffect(): SchemaCompiler.MakeEffect {
        throw new Error("unused detailed constructor")
      }
    })
    Assert.equals(SchemaParser.make(schema)({ a: "a" }), { a: "a!" })
    Assert.strictEquals(calls, 1)
  })

  it("falls back to makeEffect after an installed synchronous constructor fails", () => {
    const schema = Schema.Struct({ a: Schema.String })
    let fast = 0
    let detailed = 0
    SchemaCompiler.set(schema.ast, {
      decodeEffect: Effect.succeed,
      make: () => {
        fast++
        return SchemaCompiler.invalid
      },
      makeEffect: (input) => {
        detailed++
        return Effect.succeed(input)
      }
    })
    Assert.equals(SchemaParser.make(schema)({ a: "a" }), { a: "a" })
    Assert.strictEquals(fast, 1)
    Assert.strictEquals(detailed, 1)
  })

  it("does not return a missing result from an installed synchronous constructor", () => {
    const schema = Schema.Struct({ a: Schema.String })
    SchemaCompiler.set(schema.ast, {
      decodeEffect: Effect.succeed,
      make: () => SchemaCompiler.missing,
      makeEffect: () => Effect.succeed(SchemaCompiler.missing)
    })
    Assert.match(Assert.throws(() => SchemaParser.make(schema)({ a: "a" }), Error).message, /Schema validation failed/)
  })

  it("composes an installed synchronous child constructor in a compiled Array", () => {
    const child = Schema.Struct({ a: Schema.String })
    SchemaCompiler.set(child.ast, {
      decodeEffect: Effect.succeed,
      make: (input) => ({ a: `${(input as { readonly a: string }).a}!` }),
      makeEffect: () => {
        throw new Error("unused detailed child constructor")
      }
    })
    const schema = Schema.Array(child)
    SchemaJITCompiler.enable(schema.ast)
    Assert.equals(SchemaParser.make(schema)([{ a: "a" }, { a: "b" }]), [{ a: "a!" }, { a: "b!" }])
  })

  it("composes a compiled synchronous child constructor in a compiled Array", () => {
    const child = Schema.Struct({ a: Schema.String })
    SchemaJITCompiler.enable(child.ast)
    const childEntry = Registry.resolve(child.ast)
    const schema = Schema.Array(child)
    SchemaJITCompiler.enable(schema.ast)
    Assert.equals(SchemaParser.make(schema)([{ a: "a" }]), [{ a: "a" }])
    Assert.isTrue(Object.hasOwn(childEntry, "make"))
  })

  it("falls back to detailed construction for an invalid compiled Array", () => {
    const schema = Schema.Array(Schema.Struct({ a: Schema.String }))
    SchemaJITCompiler.enable(schema.ast)
    const make = SchemaParser.make(schema)
    Assert.equals(make([{ a: "a" }]), [{ a: "a" }])
    Assert.match(Assert.throws(() => make([{ a: 1 } as never]), Error).message, /Schema validation failed/)
  })

  it("caches interpreted construction when an installed bundle omits it", () => {
    const schema = Schema.Struct({ a: Schema.Number.pipe(Schema.withConstructorDefault(Effect.succeed(1))) })
    SchemaCompiler.set(schema.ast, {
      decodeEffect: () => {
        throw new Error("not a constructor")
      }
    })
    const entry = Registry.resolve(schema.ast)
    const make = entry.makeEffect
    Assert.strictEquals(entry.makeEffect, make)
    Assert.equals(SchemaParser.make(schema)({}), { a: 1 })
  })

  it("keeps previously captured constructors after whole-entry replacement", () => {
    const schema = Schema.Struct({ a: Schema.String })
    const make = SchemaParser.make(schema)
    Assert.equals(make({ a: "a" }), { a: "a" })
    SchemaCompiler.set(schema.ast, {
      decodeEffect: Effect.succeed,
      makeEffect: () => Effect.succeed({ a: "installed" })
    })
    Assert.equals(make({ a: "a" }), { a: "a" })
    Assert.equals(SchemaParser.make(schema)({ a: "a" }), { a: "installed" })
    SchemaCompiler.set(schema.ast, { decodeEffect: Effect.succeed })
    Assert.equals(SchemaParser.make(schema)({ a: "a" }), { a: "a" })
  })

  it("uses type-side identity without applying root defaults", () => {
    const schema = Schema.FiniteFromString.pipe(Schema.withConstructorDefault(Effect.succeed(1)))
    const ast = SchemaAST.toType(schema.ast)
    SchemaCompiler.set(ast, { decodeEffect: Effect.succeed, makeEffect: Effect.succeed })
    Assert.strictEquals(SchemaParser.make(schema)(2), 2)
    const number = Schema.Number.pipe(Schema.withConstructorDefault(Effect.succeed(1)))
    SchemaJITCompiler.enable(number.ast)
    Assert.throws(() => SchemaParser.make(number)(undefined as never))
    Assert.equals(SchemaParser.make(Schema.Struct({ number }))({}), { number: 1 })
  })

  it("preserves missing separately from undefined for installed children", () => {
    const child = Schema.optionalKey(Schema.Undefined)
    const inputs: Array<unknown> = []
    SchemaCompiler.set(child.ast, {
      decodeEffect: Effect.succeed,
      makeEffect: (input) => {
        inputs.push(input)
        return Effect.succeed(input)
      }
    })
    const schema = Schema.Struct({ child })
    Assert.equals(SchemaParser.make(schema)({}), {})
    Assert.equals(SchemaParser.make(schema)({ child: undefined }), { child: undefined })
    Assert.equals(inputs, [SchemaCompiler.missing, undefined])
  })

  it("lets parents and public roots handle missing constructor outputs", () => {
    const required = Schema.String.annotate({ title: "Required construction output" })
    const optional = Schema.optionalKey(required)
    for (const schema of [required, optional]) {
      SchemaCompiler.set(schema.ast, {
        decodeEffect: Effect.succeed,
        makeEffect: () => Effect.succeed(SchemaCompiler.missing)
      })
    }
    const schema = Schema.Struct({ required, optional })
    SchemaJITCompiler.enable(schema.ast)
    Assert.match(
      Assert.throws(() => SchemaParser.make(schema)({ required: "a" }), Error).message,
      /Schema validation failed/
    )
    Assert.equals(SchemaParser.make(Schema.Struct({ optional }))({ optional: "a" }), {})
    Assert.match(Assert.throws(() => SchemaParser.make(required)("a"), Error).message, /Schema validation failed/)
  })

  it("compiles construction only without nested records, unions or constructor defaults", () => {
    const compilesMake = (schema: Schema.Top) => Codegen.generate(schema.ast, "make") !== undefined
    Assert.isTrue(compilesMake(Schema.Struct({ a: Schema.Struct({ b: Schema.String }) })))
    Assert.isFalse(compilesMake(Schema.Struct({ a: Schema.Record(Schema.String, Schema.Number) })))
    Assert.isFalse(compilesMake(Schema.Struct({ a: Schema.Union([Schema.String, Schema.Number]) })))
    Assert.isFalse(compilesMake(Schema.Struct({
      a: Schema.Struct({ b: Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed("b"))) })
    })))
  })

  it.effect("executes async defaults once, including on later failure", () =>
    Effect.gen(function*() {
      let defaults = 0
      const schema = Schema.Struct({
        a: Schema.String.pipe(Schema.withConstructorDefault(Effect.gen(function*() {
          yield* Effect.yieldNow
          defaults++
          return "default"
        }))),
        b: Schema.Number
      })
      SchemaJITCompiler.enable(schema.ast)
      const make = SchemaParser.makeEffect(schema)
      Assert.equals(yield* make({ b: 1 }), { a: "default", b: 1 })
      Assert.strictEquals((yield* Effect.exit(make({ b: "bad" } as never)))._tag, "Failure")
      Assert.strictEquals(defaults, 2)
    }))
})
