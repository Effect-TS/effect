import { assert, describe, it } from "@effect/vitest"
import { Schema, SchemaAST, SchemaParser } from "effect"
import * as SchemaBinary from "effect/encoding/SchemaBinary"
import * as CompilerRegistry from "effect/internal/schema/compilerRegistry"
import * as SchemaAOTCompiler from "effect/schema/SchemaAOTCompiler"
import * as SchemaTransformation from "effect/SchemaTransformation"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { roots, schemas, suspendEvaluations } from "./fixtures/aot.ts"

describe("SchemaAOTCompiler", { concurrent: false }, () => {
  it("emits deterministic modules without installing a decoder", () => {
    let checks = 0
    const schema = Schema.Struct({
      value: Schema.String.check(Schema.makeFilter(() => {
        checks++
        return true
      }))
    })
    const before = CompilerRegistry.resolve(schema.ast)
    const targets = [{ ast: schema.ast, operations: ["decode"] }] as const
    const source = SchemaAOTCompiler.compile(targets)
    assert.strictEqual(SchemaAOTCompiler.compile(targets), source)
    assert.strictEqual(CompilerRegistry.resolve(schema.ast), before)
    assert.strictEqual(checks, 0)
    assert.include(source, "effect/schema/SchemaCompiler/runtime")
    assert.notInclude(source, "new Function")
    assert.notInclude(source, "SchemaJITCompiler")
  })

  it("emits only the requested operation family", () => {
    const schema = Schema.Struct({ value: Schema.String })
    const decode = SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["decode"] }])
    assert.include(decode, "case \"decode\":{")
    assert.include(decode, "case \"decodeEffect\":{")
    assert.notInclude(decode, "case \"is\":{")
    assert.notInclude(decode, "case \"make\":{")
    assert.notInclude(decode, "case \"makeEffect\":{")

    const make = SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["make"] }])
    assert.include(make, "case \"make\":{")
    assert.include(make, "case \"makeEffect\":{")
    assert.notInclude(make, "case \"is\":{")
    assert.notInclude(make, "case \"decode\":{")
  })

  it("allows a target without requested operations", () => {
    const schema = Schema.Struct({ value: Schema.String })
    const source = SchemaAOTCompiler.compile([{ ast: schema.ast, operations: [] }])
    assert.notInclude(source, "runtime.setCompiler(")
  })

  it("omits fast decode operations from diagnostic-only dependencies", () => {
    const child = Schema.Struct({ value: Schema.String })
    const schema = Schema.Array(child)
    const source = SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["decode"] }])
    assert.strictEqual(source.match(/case "decode":\{/g)?.length, 1)
    assert.strictEqual(source.match(/case "decodeEffect":\{/g)?.length, 2)

    const targeted = SchemaAOTCompiler.compile([
      { ast: schema.ast, operations: ["decode"] },
      { ast: child.ast, operations: ["decode"] }
    ])
    assert.strictEqual(targeted.match(/case "decode":\{/g)?.length, 2)
    assert.strictEqual(targeted.match(/case "decodeEffect":\{/g)?.length, 2)
  })

  it("uses registry fallbacks for operations that were not requested", async () => {
    const schema = Schema.Struct({ value: Schema.String })
    const directory = mkdtempSync(fileURLToPath(new URL("../../.schema-aot-operations-test-", import.meta.url)))
    try {
      const file = join(directory, "decode.mjs")
      writeFileSync(file, SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["decode"] }]))
      const generated = await import(`${pathToFileURL(file).href}?test=${Date.now()}`)
      generated.install([schema.ast])

      const entry = CompilerRegistry.resolve(schema.ast)
      assert.strictEqual(typeof entry.compiled, "function")
      assert.isDefined(entry.decode)
      assert.isUndefined(entry.is)
      assert.isUndefined(entry.make)
      assert.strictEqual(SchemaParser.is(schema)({ value: "a" }), true)
      assert.deepStrictEqual(SchemaParser.make(schema)({ value: "a" }), { value: "a" })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("preserves registered binary dependencies in both directions without initializing them", async () => {
    const codec = SchemaBinary.toCodec(Schema.Struct({ name: Schema.String, age: Schema.Number }))
    const parent = Schema.Struct({ payload: codec })
    const children = [codec.ast, SchemaAST.flip(codec.ast)]
    const parents = [parent.ast, SchemaAST.flip(parent.ast)]
    const calls = [0, 0]
    let initialized = 0
    const entries = children.map((ast, i) => {
      const fallback = CompilerRegistry.resolve(ast).parser
      return CompilerRegistry.set(ast, {
        get decodeEffect(): SchemaParser.Parser {
          initialized++
          return (input, options) => {
            calls[i]++
            return fallback(input, options)
          }
        }
      })
    })
    const directory = mkdtempSync(fileURLToPath(new URL("../../.schema-aot-dependency-test-", import.meta.url)))
    try {
      const file = join(directory, "decode.mjs")
      writeFileSync(file, SchemaAOTCompiler.compile(parents.map((ast) => ({ ast, operations: ["decode"] }))))
      const generated = await import(pathToFileURL(file).href)
      generated.install(parents)
      generated.install(parents)
      children.forEach((ast, i) => assert.strictEqual(CompilerRegistry.resolve(ast), entries[i]))
      assert.strictEqual(initialized, 0)

      const value = { payload: { name: "Ada", age: 36 } }
      const encoded = SchemaParser.encodeUnknownSync(parent)(value)
      assert.deepStrictEqual(SchemaParser.decodeUnknownSync(parent)(encoded), value)
      assert.deepStrictEqual(calls, [1, 1])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  for (const order of ["parent-first", "child-first", "dependency-only"] as const) {
    it(`replaces dependencies only when explicitly targeted: ${order}`, async () => {
      const child = Schema.NumberFromString.annotate({ title: order })
      const parent = Schema.Struct({ value: child })
      const directory = mkdtempSync(fileURLToPath(new URL("../../.schema-aot-target-test-", import.meta.url)))
      try {
        const originalFile = join(directory, "child.mjs")
        writeFileSync(originalFile, SchemaAOTCompiler.compile([{ ast: child.ast, operations: ["decode"] }]))
        const original = await import(pathToFileURL(originalFile).href)
        original.install([child.ast])
        const entry = CompilerRegistry.resolve(child.ast)
        const captured = SchemaParser.decodeUnknownSync(child)
        assert.strictEqual(captured("1"), 1)

        const parentTarget = { ast: parent.ast, operations: ["decode"] as const }
        const childTarget = { ast: child.ast, operations: order === "dependency-only" ? [] : ["decode"] as const }
        const targets = order === "child-first" ? [childTarget, parentTarget] : [parentTarget, childTarget]
        const file = join(directory, "parent.mjs")
        writeFileSync(file, SchemaAOTCompiler.compile(targets))
        const generated = await import(pathToFileURL(file).href)
        const asts = targets.map((target) => target.ast)
        generated.install(asts)
        const installed = CompilerRegistry.resolve(child.ast)
        if (order === "dependency-only") assert.strictEqual(installed, entry)
        else assert.notStrictEqual(installed, entry)
        assert.strictEqual(captured("2"), 2)
        assert.deepStrictEqual(SchemaParser.decodeUnknownSync(parent)({ value: "3" }), { value: 3 })
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })
  }

  it("honors enumerable excess checking directly in generated operations", async () => {
    const visible = Symbol("visible")
    const hidden = Symbol("hidden")
    const schema = Schema.StructWithRest(Schema.Struct({ fixed: Schema.optionalKey(Schema.String) }), [
      Schema.Record(Schema.TemplateLiteral(["field-", Schema.Number]), Schema.Number),
      Schema.Record(Schema.Symbol, Schema.Number)
    ])
    const directory = mkdtempSync(fileURLToPath(new URL("../../.schema-aot-excess-test-", import.meta.url)))
    try {
      const file = join(directory, "decode.mjs")
      writeFileSync(file, SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["decode", "is"] }]))
      const generated = await import(pathToFileURL(file).href)
      generated.install([schema.ast])
      const { decode, is } = CompilerRegistry.resolve(schema.ast)
      assert.ok(decode, "Expected a compiled decoder")
      assert.ok(is, "Expected a compiled type guard")
      const strict = { onExcessProperty: "error" } as const
      const expected = { "field-1": 1, [visible]: 2 }
      const input = Object.defineProperties({ ...expected }, {
        fixed: { value: "declared", enumerable: false },
        "field-2": { value: "invalid", enumerable: false },
        [hidden]: {
          enumerable: false,
          get() {
            throw new Error("Non-enumerable properties must not be read")
          }
        }
      })
      for (const options of [SchemaAST.defaultParseOptions, strict]) {
        assert.deepStrictEqual(decode(input, options), { ...expected, fixed: "declared" })
        assert.isTrue(is(input, options))
        assert.strictEqual(decode({ [visible]: "invalid" }, options), CompilerRegistry.invalid)
      }
      assert.strictEqual(decode({ ...expected, extra: 1 }, strict), CompilerRegistry.invalid)
      assert.isFalse(is({ ...expected, extra: 1 }, strict))
      assert.deepStrictEqual(decode({}, strict), {})
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("initializes dependency operations on first use", async () => {
    const child = Schema.String.pipe(
      Schema.decodeTo(
        Schema.Number,
        SchemaTransformation.transform({ decode: Number, encode: String })
      ),
      Schema.annotate({ title: "lazy AOT dependency" })
    )
    const schema = Schema.Struct({ child })
    const directory = mkdtempSync(fileURLToPath(new URL("../../.schema-aot-lazy-test-", import.meta.url)))
    try {
      const file = join(directory, "decode.mjs")
      writeFileSync(file, SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["decode"] }]))
      const generated = await import(`${pathToFileURL(file).href}?test=${Date.now()}`)
      generated.install([schema.ast])

      const dependency = CompilerRegistry.resolve(child.ast)
      assert.isFalse(Object.hasOwn(dependency, "decodeEffect"))

      const decode = SchemaParser.decodeUnknownSync(schema)
      assert.deepStrictEqual(decode({ child: "1" }), { child: 1 })
      assert.isFalse(Object.hasOwn(dependency, "decodeEffect"))

      assert.throws(() => decode({ child: false }))
      assert.isTrue(Object.hasOwn(dependency, "decodeEffect"))
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("deduplicates repeated roots and dependencies shared across roots", () => {
    const child = Schema.Struct({ value: Schema.String })
    const first = Schema.Struct({ child })
    const second = Schema.Array(child)
    const source = SchemaAOTCompiler.compile([
      { ast: first.ast, operations: ["decode"] },
      { ast: second.ast, operations: ["decode"] }
    ])
    assert.strictEqual(
      SchemaAOTCompiler.compile([
        { ast: first.ast, operations: ["decode"] },
        { ast: second.ast, operations: ["decode"] },
        { ast: first.ast, operations: ["decode"] },
        { ast: second.ast, operations: ["decode"] }
      ]),
      source
    )
    assert.strictEqual(source.match(/runtime\.setCompiler(?:Dependency)?\(/g)?.length, 3)
  })

  it("reuses identical decoder factories", () => {
    const schema = Schema.Union(
      Array.from({ length: 8 }, (_, tag) => Schema.Struct({ tag: Schema.Literal(tag), value: Schema.Number }))
    )
    const source = SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["decode"] }])
    assert.strictEqual(source.match(/function d\d+\(ast,resolve,operation\)/g)?.length, 2)
  })

  it("compiles binary codecs and preserves their ordinary value validation", async () => {
    const Person = Schema.Struct({ age: Schema.Number })
    const codec = SchemaBinary.toCodec(Person)
    const projected = Schema.toType(codec)
    const asts = [codec.ast, Schema.flip(codec).ast, projected.ast, Schema.flip(projected).ast]
    const targets = asts.map((ast) => ({ ast, operations: ["decode"] as const }))
    const source = SchemaAOTCompiler.compile(targets)

    const directory = mkdtempSync(fileURLToPath(new URL("../../.schema-aot-binary-test-", import.meta.url)))
    try {
      const file = join(directory, "decode.mjs")
      writeFileSync(file, source!)
      const generated = await import(pathToFileURL(file).href)
      generated.install(asts)

      const valueEntry = CompilerRegistry.resolve(Person.ast)
      assert.isDefined(valueEntry.compiled)
      const encode = Schema.encodeUnknownSync(codec)
      const bytes = encode({ age: 42 })
      const person: { age: unknown } = Schema.decodeUnknownSync(codec)(bytes)
      assert.deepStrictEqual(person, { age: 42 })

      const strict = Schema.encodeUnknownSync(codec, { onExcessProperty: "error" })
      assert.deepStrictEqual(strict({ age: 42 }), bytes)
      assert.throws(() => strict({ age: 42, extra: true }), Schema.SchemaError)

      const is = Schema.is(codec)
      assert.isTrue(is(person))
      person.age = "wrong"
      assert.isFalse(is(person))

      for (const parse of [Schema.encodeUnknownSync(projected), Schema.decodeUnknownSync(projected)]) {
        assert.deepStrictEqual(parse({ age: 42, extra: true }), { age: 42 })
        assert.throws(() => parse({ age: "wrong" }), Schema.SchemaError)
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("preserves required, optional, and __proto__ property presence checks", () => {
    const schema = Schema.Struct({
      required: Schema.UndefinedOr(Schema.String),
      plain: Schema.String,
      constructor: Schema.String,
      optional: Schema.optionalKey(Schema.String),
      ["__proto__"]: Schema.String
    })
    const decode = SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["decode"] }])
    assert.include(decode, "if(!(\"required\" in i))return I")
    assert.notInclude(decode, "if(!(\"plain\" in i))")
    assert.notInclude(decode, "if(!(\"optional\" in i))")
    assert.include(decode, "if(\"optional\" in i){")
    assert.include(decode, "if(!(Object.hasOwn(i,\"__proto__\")))return I")
    assert.include(decode, "if(!(Object.hasOwn(i,\"constructor\")))return I")

    const guard = SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["is"] }])
    assert.include(guard, "if(!(\"required\" in i))return false")
  })

  it("runs generated decoders without dynamic code generation", () => {
    const directory = mkdtempSync(fileURLToPath(new URL("../../.schema-aot-test-", import.meta.url)))
    try {
      for (const [name, schema] of Object.entries(schemas)) {
        writeFileSync(
          join(directory, `${name}.mjs`),
          SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["decode", "is", "make"] }])
        )
      }
      writeFileSync(
        join(directory, "all.mjs"),
        SchemaAOTCompiler.compile(roots.map((ast) => ({ ast, operations: ["decode", "is", "make"] })))
      )
      writeFileSync(join(directory, "empty.mjs"), SchemaAOTCompiler.compile([]))
      assert.strictEqual(suspendEvaluations, 0)
      for (const mode of ["single", "multiple"]) {
        const output = execFileSync(process.execPath, [
          "--disallow-code-generation-from-strings",
          "--import",
          fileURLToPath(new URL("./fixtures/aot-import-guard.ts", import.meta.url)),
          fileURLToPath(new URL("./fixtures/aot-runner.ts", import.meta.url)),
          directory,
          mode
        ], { encoding: "utf8" })
        assert.include(output, "AOT integration passed")
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }, 20_000)
})
