import { Exit, Option } from "effect"
import type * as Schema from "effect/Schema"
import type * as SchemaJITCompiler from "effect/schema/SchemaJITCompiler"
import { Assert } from "effect/testing"
import { describe, it, vi } from "vitest"

const SCHEMA_MODULE_PATH = "../../src/Schema.ts"

describe("HMR", () => {
  it("sanity check: reload produces distinct constructors", async () => {
    const PATH = "./fixtures/HMR-sanity-check.ts"
    const mod1: any = await vi.importActual(PATH)
    vi.resetModules()
    const mod2: any = await vi.importActual(PATH)

    const a = new mod1.A("a")
    Assert.strictEquals(a instanceof mod1.A, true)

    Assert.strictEquals(a instanceof mod2.A, false)
  })

  it("isAST", async () => {
    const SCHEMA_AST_MODULE_PATH = "../../src/SchemaAST.ts"
    const mod1: any = await vi.importActual(SCHEMA_AST_MODULE_PATH)
    vi.resetModules()
    const mod2: any = await vi.importActual(SCHEMA_AST_MODULE_PATH)

    const isAST = mod1.isAST

    const b = mod2.unknown

    Assert.isTrue(isAST(b))
  })

  it("isSchema", async () => {
    const mod1: any = await vi.importActual(SCHEMA_MODULE_PATH)
    vi.resetModules()
    const mod2: any = await vi.importActual(SCHEMA_MODULE_PATH)

    const isSchema = mod1.isSchema

    const schema = mod2.Unknown

    Assert.isTrue(isSchema(schema))
  })

  it("isSchemaError", async () => {
    const mod1: any = await vi.importActual(SCHEMA_MODULE_PATH)
    vi.resetModules()
    const mod2: any = await vi.importActual(SCHEMA_MODULE_PATH)

    const exit = mod1.decodeUnknownExit(mod1.String)(null)
    Assert.isTrue(Exit.isFailure(exit))
    const o: any = Exit.findErrorOption(exit)
    Assert.isTrue(Option.isSome(o))
    const schemaError = o.value
    Assert.isTrue(mod2.isSchemaError(schemaError))
  })

  it("parses fields from another module copy", async () => {
    const mod1 = await vi.importActual<typeof Schema>(SCHEMA_MODULE_PATH)
    vi.resetModules()
    const mod2 = await vi.importActual<typeof Schema>(SCHEMA_MODULE_PATH)

    const encode = mod2.encodeSync(mod2.Struct({ a: mod1.optionalKey(mod1.String) }))
    Assert.equals(encode({ a: "" }), { a: "" })
    Assert.equals(encode({}), {})
  })

  it.each(["interpreted", "compiled"])("preserves foreign parser outputs with %s consumers", async (mode) => {
    const mod1 = await vi.importActual<typeof Schema>(SCHEMA_MODULE_PATH)
    vi.resetModules()
    const mod2 = await vi.importActual<typeof Schema>(SCHEMA_MODULE_PATH)
    const compiler = mode === "compiled"
      ? await vi.importActual<typeof SchemaJITCompiler>("../../src/schema/SchemaJITCompiler.ts")
      : undefined
    const taggedData = { [Symbol.for("effect/schema/parser/missing")]: true }
    const cases: ReadonlyArray<{ readonly schema: Schema.Codec<unknown>; readonly input: unknown }> = [
      { schema: mod1.String, input: "" },
      { schema: mod1.Boolean, input: false },
      { schema: mod1.Number, input: -0 },
      { schema: mod1.Literal(0), input: -0 },
      { schema: mod1.Unknown, input: undefined },
      { schema: mod1.Unknown, input: null },
      { schema: mod1.Unknown, input: taggedData },
      { schema: mod2.Struct({ a: mod1.optionalKey(mod1.String) }), input: {} },
      { schema: mod2.Struct({ a: mod1.optionalKey(mod1.String) }), input: { a: "" } },
      { schema: mod2.Struct({ a: mod1.optionalKey(mod1.Unknown) }), input: { a: undefined } },
      { schema: mod2.Struct({ a: mod1.Unknown }), input: { a: taggedData } },
      { schema: mod2.Array(mod1.Number), input: [-0, 0, 1] }
    ]
    for (const { input, schema } of cases) {
      compiler?.enable(schema.ast)
      compiler?.enable(mod2.flip(schema).ast)
      Assert.equals(mod2.decodeUnknownSync(schema)(input), input)
      Assert.equals(mod2.encodeUnknownSync(schema)(input), input)
    }
  })

  it("Schema.Class", async () => {
    const PATH = "./fixtures/HMR-Class.ts"
    const mod1: any = await vi.importActual(PATH)
    vi.resetModules()
    const mod2: any = await vi.importActual(PATH)
    const schema: any = await vi.importActual(SCHEMA_MODULE_PATH)

    const a = new mod1.A({ a: "a" })
    Assert.strictEquals(a instanceof mod1.A, true)

    const b = new mod2.A({ a: "a" })

    Assert.strictEquals(b instanceof mod1.A, false)
    Assert.strictEquals(String(schema.encodeUnknownExit(mod1.A)(b)), `Success({"a":"a"})`)
    Assert.strictEquals(mod1.A.make(b), b)

    const nested = schema.Struct({ rows: schema.Array(mod1.A) })
    Assert.strictEquals(nested.make({ rows: [b] }).rows[0], b)
  })
})
