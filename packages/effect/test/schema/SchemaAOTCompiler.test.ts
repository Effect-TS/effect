import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Schema, SchemaAST, SchemaParser } from "effect"
import * as CompilerRegistry from "effect/internal/schema/compilerRegistry"
import * as SchemaAOTCompiler from "effect/schema/SchemaAOTCompiler"
import * as SchemaTransformation from "effect/SchemaTransformation"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { roots, schemas, suspendEvaluations } from "./fixtures/aot.ts"

async function compileInstaller(...targets: ReadonlyArray<SchemaAOTCompiler.Target>): Promise<() => void> {
  const directory = mkdtempSync(fileURLToPath(new URL("../../.schema-aot-test-", import.meta.url)))
  try {
    const file = join(directory, "compiled.mjs")
    writeFileSync(file, SchemaAOTCompiler.compile(targets))
    const { install } = await import(pathToFileURL(file).href)
    const asts = targets.map((target) => target.ast)
    return () => install(asts)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

describe("SchemaAOTCompiler", { concurrent: false }, () => {
  it("passes the complete array of converted objects to checks in both directions", async () => {
    const values: Array<ReadonlyArray<number>> = []
    const row = Schema.Struct({ _tag: Schema.Literal("Success"), id: Schema.NumberFromString })
    const schema = Schema.Array(row).check(Schema.makeFilter((rows) => {
      values.push(rows.map((r) => r.id))
      return rows.every((r) => r.id > 0)
    }))
    const install = await compileInstaller(
      { ast: schema.ast, operations: ["decode"] },
      { ast: SchemaAST.flip(schema.ast), operations: ["decode"] }
    )
    install()
    const input = [{ _tag: "Success", id: "1" }, { _tag: "Success", id: "2" }] as const
    const decoded = SchemaParser.decodeUnknownSync(schema)(input)
    assert.deepStrictEqual(SchemaParser.encodeUnknownSync(schema)(decoded), input)
    assert.isTrue(Exit.isFailure(SchemaParser.decodeUnknownExit(schema)([{ _tag: "Success", id: "-1" }])))
    assert.deepStrictEqual(values, [[1, 2], [1, 2], [-1]])
  })

  it("checks primitive union members in order and honors disabled checks", async () => {
    const calls: Array<string> = []
    const member = (name: string) =>
      Schema.String.check(Schema.makeFilter((value) => {
        calls.push(name)
        return value === name
      }))
    const schema = Schema.Union([Schema.Literals(["x", "y"]), member("a"), member("b")])
    const install = await compileInstaller({ ast: schema.ast, operations: ["is", "decode"] })
    install()
    const is = Schema.is(schema)
    assert.isTrue(is("x"))
    assert.isFalse(is(1))
    assert.deepStrictEqual(calls, [])
    assert.isTrue(is("b"))
    assert.deepStrictEqual(calls, ["a", "b"])
    calls.length = 0
    const decode = Schema.decodeUnknownSync(schema)
    assert.strictEqual(decode("other", { disableChecks: true }), "other")
    assert.deepStrictEqual(calls, [])
    assert.strictEqual(decode("a"), "a")
    assert.deepStrictEqual(calls, ["a"])
  })

  it("leaves nested user checks and getters on a single detailed pass", async () => {
    let reads = 0
    let checks = 0
    const value = Schema.Struct({
      name: Schema.String.check(Schema.makeFilter(() => {
        checks++
        return false
      }))
    })
    const schema = Schema.Struct({ count: Schema.FiniteFromString, record: Schema.NullOr(value) })
    const install = await compileInstaller({ ast: schema.ast, operations: ["decode"] })
    install()
    const result = Schema.decodeUnknownExit(schema)({
      count: "1",
      record: {
        get name() {
          reads++
          return "bad"
        }
      }
    })
    assert.isTrue(Exit.isFailure(result))
    assert.strictEqual(reads, 1)
    assert.strictEqual(checks, 1)
  })

  it("keeps absent keys, explicit undefined and defaults distinct alongside a conversion", async () => {
    const schema = Schema.Struct({
      count: Schema.FiniteFromString,
      note: Schema.optionalKey(Schema.NonEmptyString),
      value: Schema.optional(Schema.String),
      label: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("default")))
    })
    const install = await compileInstaller(
      { ast: schema.ast, operations: ["decode"] },
      { ast: SchemaAST.flip(schema.ast), operations: ["decode"] }
    )
    install()
    const decoded = SchemaParser.decodeUnknownSync(schema)({ count: "3", value: undefined })
    assert.deepStrictEqual(decoded, { count: 3, value: undefined, label: "default" })
    assert.deepStrictEqual(SchemaParser.encodeUnknownSync(schema)(decoded), {
      count: "3",
      value: undefined,
      label: "default"
    })
  })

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
    assert.strictEqual(source, SchemaAOTCompiler.compile([]))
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
    const install = await compileInstaller({ ast: schema.ast, operations: ["decode"] })
    install()

    const entry = CompilerRegistry.resolve(schema.ast)
    assert.strictEqual(typeof entry.compiled, "function")
    assert.isDefined(entry.decode)
    assert.isUndefined(entry.is)
    assert.isUndefined(entry.make)
    assert.strictEqual(SchemaParser.is(schema)({ value: "a" }), true)
    assert.deepStrictEqual(SchemaParser.make(schema)({ value: "a" }), { value: "a" })
  })

  it("preserves registered dependencies in both directions without initializing them", async () => {
    const codec = Schema.NumberFromString.annotate({ title: "registered child" })
    const parent = Schema.Struct({ payload: codec })
    const children = [codec.ast, SchemaAST.flip(codec.ast)]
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
    const install = await compileInstaller(
      { ast: parent.ast, operations: ["decode"] },
      { ast: SchemaAST.flip(parent.ast), operations: ["decode"] }
    )
    install()
    install()
    children.forEach((ast, i) => assert.strictEqual(CompilerRegistry.resolve(ast), entries[i]))
    assert.strictEqual(initialized, 0)

    const value = { payload: 36 }
    const encoded = SchemaParser.encodeUnknownSync(parent, { errors: "all" })(value)
    assert.deepStrictEqual(encoded, { payload: "36" })
    assert.deepStrictEqual(SchemaParser.decodeUnknownSync(parent, { errors: "all" })(encoded), value)
    assert.deepStrictEqual(calls, [1, 1])
  })

  for (const order of ["parent-first", "child-first", "dependency-only"] as const) {
    it(`replaces dependencies only when explicitly targeted: ${order}`, async () => {
      const child = Schema.NumberFromString.annotate({ title: order })
      const parent = Schema.Struct({ value: child })
      const childTarget = { ast: child.ast, operations: ["decode"] as const }
      const parentTarget = { ast: parent.ast, operations: ["decode"] as const }
      const installChild = await compileInstaller(childTarget)
      installChild()
      const original = CompilerRegistry.resolve(child.ast)
      const captured = SchemaParser.decodeUnknownSync(child)
      assert.strictEqual(captured("1"), 1)

      const targets = {
        "parent-first": [parentTarget, childTarget],
        "child-first": [childTarget, parentTarget],
        "dependency-only": [parentTarget, { ast: child.ast, operations: [] }]
      }[order]
      const install = await compileInstaller(...targets)
      install()
      const installed = CompilerRegistry.resolve(child.ast)
      if (order === "dependency-only") assert.strictEqual(installed, original)
      else assert.notStrictEqual(installed, original)
      assert.strictEqual(captured("2"), 2)
      assert.deepStrictEqual(SchemaParser.decodeUnknownSync(parent)({ value: "3" }), { value: 3 })
    })
  }

  it("honors enumerable excess checking directly in generated operations", async () => {
    const visible = Symbol("visible")
    const hidden = Symbol("hidden")
    const schema = Schema.StructWithRest(Schema.Struct({ fixed: Schema.optionalKey(Schema.String) }), [
      Schema.Record(Schema.TemplateLiteral(["field-", Schema.Number]), Schema.Number),
      Schema.Record(Schema.Symbol, Schema.Number)
    ])
    const install = await compileInstaller({ ast: schema.ast, operations: ["decode", "is"] })
    install()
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
  })

  it("upgrades an interpreted dependency and initializes its compiled operations on first use", async () => {
    const child = Schema.String.pipe(
      Schema.decodeTo(
        Schema.Number,
        SchemaTransformation.transform({ decode: Number, encode: String })
      ),
      Schema.annotate({ title: "lazy AOT dependency" })
    )
    const schema = Schema.Struct({ child })
    assert.strictEqual(SchemaParser.decodeUnknownSync(child)("1"), 1)
    assert.isUndefined(CompilerRegistry.resolve(child.ast).compiled)

    const install = await compileInstaller({ ast: schema.ast, operations: ["decode"] })
    install()

    const dependency = CompilerRegistry.resolve(child.ast)
    assert.isFunction(dependency.compiled)
    assert.isFalse(Object.hasOwn(dependency, "decodeEffect"))

    const decode = SchemaParser.decodeUnknownSync(schema)
    assert.deepStrictEqual(decode({ child: "1" }), { child: 1 })
    assert.isFalse(Object.hasOwn(dependency, "decodeEffect"))

    assert.throws(() => decode({ child: false }))
    assert.isTrue(Object.hasOwn(dependency, "decodeEffect"))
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

  it("shares a decoder across roots with different string literals and conversions", async () => {
    const schemas = ["created", "updated", "removed"].map((kind) =>
      Schema.Struct({ kind: Schema.Literal(kind), value: Schema.FiniteFromString })
    )
    const targets = schemas.map(({ ast }) => ({ ast, operations: ["decode"] as const }))
    const source = SchemaAOTCompiler.compile(targets)
    assert.strictEqual(source.match(/function d\d+\(ast,resolve,operation\)/g)?.length, 1)
    const install = await compileInstaller(...targets)
    install()
    const decode = SchemaParser.decodeUnknownSync(schemas[1])
    assert.deepStrictEqual(decode({ kind: "updated", value: "1" }), { kind: "updated", value: 1 })
    assert.throws(() => decode({ kind: "created", value: "1" }))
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

  it("inlines built-in representations and primitive unions while keeping unknown checks on K", () => {
    const schema = Schema.Struct({
      id: Schema.String,
      createdAt: Schema.Finite,
      rowKind: Schema.optional(Schema.Literals(["primary", "secondary"])),
      sha256: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)))),
      annotatedInt: Schema.Number.check(Schema.isInt().annotate({ expected: "custom" }).abort())
    })
    const source = SchemaAOTCompiler.compile([{ ast: schema.ast, operations: ["decode", "is"] }])
    assert.include(source, "Number.isFinite(")
    assert.include(source, "Number.isSafeInteger(")
    assert.include(source, "new RegExp(")
    assert.notInclude(source, "U(C[")
    assert.notInclude(source, "K(C[")

    const custom = Schema.Struct({
      value: Schema.Number.check(
        Schema.makeFilter<number>((n) => Number.isSafeInteger(n) && n > 0, {
          representation: { id: "test/positiveInt", payload: null }
        })
      )
    })
    const customSource = SchemaAOTCompiler.compile([{ ast: custom.ast, operations: ["is"] }])
    assert.include(customSource, "K(C[")
  })

  it("runs generated checks using built-in representation identities", async () => {
    let runs = 0
    const integer = Schema.makeFilter<number>((value) => {
      runs++
      return Number.isSafeInteger(value)
    }, { representation: { id: "effect/schema/isInt", payload: null } })
    const schema = Schema.Struct({
      int: Schema.Number.check(integer.annotate({ expected: "an integer" }).abort()),
      finite: Schema.Finite,
      positive: Schema.Number.check(Schema.isGreaterThan(0)),
      bounded: Schema.Number.check(Schema.isGreaterThanOrEqualTo(-5).and(Schema.isLessThanOrEqualTo(9))),
      less: Schema.Number.check(Schema.isLessThan(10)),
      lessOrEqual: Schema.Number.check(Schema.isLessThanOrEqualTo(10)),
      label: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(5)),
      items: Schema.Array(Schema.String).check(Schema.isBetweenLength(1, 3)),
      global: Schema.String.check(Schema.isPattern(/^ab$/gu)),
      sticky: Schema.String.check(Schema.isPattern(/ab/yu)),
      optional: Schema.optional(Schema.NullOr(Schema.Number.check(integer)))
    })
    const targets = [{ ast: schema.ast, operations: ["decode", "is"] }] as const
    const source = SchemaAOTCompiler.compile(targets)
    assert.notInclude(source, "K(C[")
    assert.notInclude(source, "U(C[")
    const install = await compileInstaller(...targets)
    install()

    const guard = SchemaParser.is(schema)
    const decode = SchemaParser.decodeUnknownExit(schema)
    const input = {
      int: -1,
      finite: 0,
      positive: 1,
      bounded: -5,
      less: NaN,
      lessOrEqual: NaN,
      label: "abc",
      items: ["a"],
      global: "ab",
      sticky: "ab",
      optional: null
    }
    for (let i = 0; i < 2; i++) {
      assert.strictEqual(guard(input), true)
      const result = decode(input)
      assert(Exit.isSuccess(result))
      assert.deepStrictEqual(result.value, input)
    }
    assert.strictEqual(runs, 0)
    for (
      const invalid of [
        { ...input, int: 1.5 },
        { ...input, finite: Infinity },
        { ...input, positive: 0 },
        { ...input, bounded: -6 },
        { ...input, bounded: 10 },
        { ...input, less: 10 },
        { ...input, lessOrEqual: 11 },
        { ...input, label: "a" },
        { ...input, label: "abcdef" },
        { ...input, items: [] },
        { ...input, items: ["a", "b", "c", "d"] },
        { ...input, global: "ac" },
        { ...input, sticky: "xab" },
        { ...input, optional: 1.5 }
      ]
    ) {
      assert.strictEqual(guard(invalid), false)
      assert(Exit.isFailure(decode(invalid)))
      assert(Exit.isSuccess(decode(invalid, { disableChecks: true })))
    }
  })

  it("retains runtime checks for unsupported representations", async () => {
    const annotations: Array<Schema.Annotations.Filter> = [
      {},
      { representation: { id: "test/positive", payload: null } },
      { representation: { id: "effect/schema/isInt", payload: {} } },
      { representation: { id: "effect/schema/isFinite", payload: false } },
      { representation: { id: "effect/schema/isGreaterThan", payload: { exclusiveMinimum: "0" } } },
      { representation: { id: "effect/schema/isGreaterThanOrEqualTo", payload: { minimum: Infinity } } },
      { representation: { id: "effect/schema/isLessThan", payload: {} } },
      { representation: { id: "effect/schema/isLessThanOrEqualTo", payload: { maximum: NaN } } },
      { representation: { id: "effect/schema/isInt", payload: null, schemas: [Schema.Number.ast] } },
      { representation: { id: "effect/schema/isMinLength", payload: { minLength: 1 } } }
    ]
    for (const metadata of annotations) {
      const schema = Schema.Number.check(Schema.makeFilter<number>((value) => value > 0, metadata))
      const targets = [{ ast: schema.ast, operations: ["decode", "is"] }] as const
      assert.include(SchemaAOTCompiler.compile(targets), "K(C[")
      const install = await compileInstaller(...targets)
      install()
      assert.strictEqual(SchemaParser.is(schema)(1), true)
      assert.strictEqual(SchemaParser.is(schema)(-1), false)
      assert(Exit.isSuccess(SchemaParser.decodeUnknownExit(schema)(1)))
      assert(Exit.isFailure(SchemaParser.decodeUnknownExit(schema)(-1)))
    }

    const stringAnnotations: Array<Schema.Annotations.Filter> = [
      { representation: { id: "effect/schema/isMinLength", payload: { minLength: 0.5 } } },
      { representation: { id: "effect/schema/isMaxLength", payload: { maxLength: -1 } } },
      { representation: { id: "effect/schema/isBetweenLength", payload: { minimum: 1 } } },
      { representation: { id: "effect/schema/isPattern", payload: { source: "[", flags: "u" } } },
      { representation: { id: "effect/schema/isPattern", payload: { source: "a", flags: "gg" } } },
      { representation: { id: "effect/schema/isPattern", payload: { source: "a", flags: "ig" } } },
      { representation: { id: "effect/schema/isPattern", payload: { source: 1, flags: "" } } }
    ]
    for (const metadata of stringAnnotations) {
      const schema = Schema.String.check(Schema.makeFilter<string>((value) => value === "ok", metadata))
      const targets = [{ ast: schema.ast, operations: ["decode", "is"] }] as const
      assert.include(SchemaAOTCompiler.compile(targets), "K(C[")
      const install = await compileInstaller(...targets)
      install()
      assert.strictEqual(SchemaParser.is(schema)("ok"), true)
      assert.strictEqual(SchemaParser.is(schema)("bad"), false)
      assert(Exit.isSuccess(SchemaParser.decodeUnknownExit(schema)("ok")))
      assert(Exit.isFailure(SchemaParser.decodeUnknownExit(schema)("bad")))
    }
  })

  it("uses the current representation and retains mixed custom check groups", async () => {
    const removed = Schema.Number.check(Schema.isInt().annotate({ representation: undefined }))
    const renamed = Schema.Number.check(Schema.isInt({ representation: { id: "test/integer", payload: null } }))
    const mixed = Schema.Number.check(Schema.isInt().and(Schema.makeFilter<number>((value) => value > 0)))
    for (const schema of [removed, renamed, mixed]) {
      const targets = [{ ast: schema.ast, operations: ["decode", "is"] }] as const
      assert.include(SchemaAOTCompiler.compile(targets), "K(C[")
      const install = await compileInstaller(...targets)
      install()
      assert.strictEqual(SchemaParser.is(schema)(1), true)
      assert.strictEqual(SchemaParser.is(schema)(1.5), false)
    }
    assert.strictEqual(SchemaParser.is(mixed)(-1), false)
  })

  it("preserves literal lookup behavior for duplicates, NaN, symbols, and empty unions", async () => {
    const token = Symbol("token")
    const cases = [
      {
        schema: Schema.Union([
          Schema.Enum({ first: 1, duplicate: 1, shared: 2 }),
          Schema.Literal(2)
        ], { mode: "oneOf" }),
        valid: [1],
        invalid: [2, 3]
      },
      {
        schema: Schema.Union([Schema.Literal(1), Schema.Literal(1), Schema.UniqueSymbol(token)]),
        valid: [1, token],
        invalid: [NaN, 2, Symbol("token")]
      },
      { schema: Schema.Union([]), valid: [], invalid: [undefined, null, 0, ""] }
    ]
    for (const { invalid, schema, valid } of cases) {
      const install = await compileInstaller({ ast: schema.ast, operations: ["decode", "is"] })
      install()
      const guard = SchemaParser.is(schema)
      const decode = SchemaParser.decodeUnknownExit(schema)
      for (const input of valid) {
        assert.strictEqual(guard(input), true)
        const result = decode(input)
        assert(Exit.isSuccess(result))
        assert.deepStrictEqual(result.value, input)
      }
      for (const input of invalid) {
        assert.strictEqual(guard(input), false)
        assert(Exit.isFailure(decode(input)))
      }
    }
  })

  it("preserves enum aliases, mixed values, empty enums, and unions with other primitives", async () => {
    for (
      const values of [{ open: "open", alias: "open", zero: 0, negative: -1 }, { a: 1, b: 2, c: 3, d: 4, e: 5 }, {}]
    ) {
      const enumeration = Schema.Enum(values)
      const schema = Schema.Struct({ value: enumeration, mixed: Schema.Union([enumeration, Schema.Boolean]) })
      const install = await compileInstaller({ ast: schema.ast, operations: ["decode", "is"] })
      install()
      const decode = SchemaParser.decodeUnknownExit(schema)
      const guard = SchemaParser.is(schema)
      for (const value of Object.values(values)) {
        for (const mixed of [value, true, false]) {
          const input = { value, mixed }
          const result = decode(input)
          assert(Exit.isSuccess(result))
          assert.deepStrictEqual(result.value, input)
          assert.strictEqual(guard(input), true)
        }
      }
      for (const value of ["absent", NaN, undefined, null, false]) {
        const input = { value, mixed: true }
        assert(Exit.isFailure(decode(input)))
        assert.strictEqual(guard(input), false)
      }
    }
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
