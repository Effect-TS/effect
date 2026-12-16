import { afterAll, describe, it } from "@effect/vitest"
import {
  code,
  deferred,
  docComment,
  importDefault,
  importNamed,
  importNamespace,
  indent,
  join,
  literal,
  Module,
  propertyKey
} from "effect/Codegen"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as SchemaRepresentation from "effect/SchemaRepresentation"
import { Assert } from "effect/testing"
import { checkGeneratedModules, withGeneratedModule } from "./utils/generatedModule.ts"

describe("schema code generation", () => {
  const sources = new Map<string, string>()
  afterAll(() => checkGeneratedModules(sources), 60_000)

  it("shares names, imports and symbol identities with the rest of the module", async () => {
    const key = Symbol("key")
    const schema = Schema.Struct({
      [key]: Schema.Option(Schema.String),
      n: Schema.Int,
      state: Schema.Enum({ Red: 1, Blue: 2 })
    }).annotate({ identifier: "Root" })
    const document = SchemaRepresentation.toRepresentations([schema.ast, Schema.Number.ast, Schema.String.ast])
    const input = {
      Root: document.representations[0],
      "1": document.representations[1],
      "user-id": document.representations[2]
    }
    const module = new Module()
    const helper = module.declare("Root")
    module.define(helper, [code`export const ${helper} = 0`])
    const same = SchemaRepresentation.toRepresentation(Schema.UniqueSymbol(key).ast)
    module.addSchemas({ SymbolType: same.representation }, { references: same.references, typeOnly: true })
    const schemas = module.addSchemas(input, { references: document.references })
    const root = schemas.get("Root")!
    Assert.strictEquals(root.name, "Root1")
    const consumer = module.declare("Consumer")
    module.define(consumer, [code`export const ${consumer} = ${root}`], [root])
    module.addSchemas({ Same: same.representation }, { references: same.references })
    for (const name of ["Schema", "Option"]) {
      const local = module.declare(name)
      module.define(local, [code`export const ${local} = 0`])
    }
    const source = module.print()
    sources.set("schemas", source)
    await withGeneratedModule<Record<string, any>>(source, (generated) => {
      const rootSchema = generated[root.name]
      Assert.strictEquals(generated.Consumer, rootSchema)
      Assert.strictEquals(generated.Schema, 0)
      Assert.strictEquals(generated.Option, 0)
      const keys = Object.getOwnPropertySymbols(rootSchema.fields)
      Assert.strictEquals(keys.length, 1)
      Assert.isTrue(Schema.is(generated.Same)(keys[0]))
      const value = { [keys[0]]: Option.some("ok"), n: 1, state: 1 }
      Assert.equals(Schema.decodeUnknownSync(rootSchema)(value), value)
      Assert.isFalse(Schema.is(rootSchema)({ ...value, n: 1.5 }))
      const number = generated[schemas.get("1")!.name]
      const string = generated[schemas.get("user-id")!.name]
      Assert.isTrue(Schema.is(number)(42))
      Assert.isFalse(Schema.is(number)("42"))
      Assert.isTrue(Schema.is(string)("ok"))
      Assert.isFalse(Schema.is(string)(42))
    })

    const types = new Module()
    types.addSchemas(input, { references: document.references, typeOnly: true })
    const typeSource = types.print()
    Assert.notIncludes(typeSource, "Schema.Struct")
    Assert.includes(typeSource, "declare enum")
    Assert.includes(typeSource, "declare const")
    sources.set("types", typeSource)
  })

  it("preserves recursive schemas and initializes their eager consumers", async () => {
    interface Tree {
      readonly children: ReadonlyArray<Tree>
    }
    const tree: Schema.Codec<Tree> = Schema.Struct({
      children: Schema.Array(Schema.suspend(() => tree))
    }).annotate({ identifier: "Tree" })
    const document = SchemaRepresentation.toRepresentations([Schema.Array(tree).ast, tree.ast])
    const module = new Module()
    const schemas = module.addSchemas({
      Forest: document.representations[0],
      Tree: document.representations[1]
    }, { references: document.references })
    const source = module.print()
    sources.set("recursive", source)
    await withGeneratedModule<Record<string, Schema.Codec<unknown>>>(source, (generated) => {
      const value = { children: [{ children: [] }] }
      Assert.equals(Schema.decodeUnknownSync(generated[schemas.get("Forest")!.name])([value]), [value])
      Assert.isFalse(Schema.is(generated[schemas.get("Tree")!.name])({ children: [null] }))
    })
  })
})

describe("module code generation", () => {
  it("keeps independently created modules isolated", () => {
    const first = new Module()
    const second = new Module()
    const a = first.declare("A")
    const b = second.declare("A")
    Assert.strictEquals(first.define(a, [code`const ${a} = 1`]), first)
    second.define(b, [code`const ${b} = 2`])

    Assert.strictEquals(first.print(), "const A = 1\n")
    Assert.strictEquals(second.print(), "const A = 2\n")
    Assert.includes(
      Assert.throws(() => second.define(a, ["1"]), Error).message,
      "Expected a declaration binding owned by this module"
    )
    Assert.includes(
      Assert.throws(() => second.declare("x", { scope: first.scope() }), Error).message,
      "Scope belongs to another module"
    )
  })

  it("can keep accumulating after finalization without changing previous output", () => {
    const module = new Module()
    const tools = importNamespace("tools", "Tools")
    module.add(code`use(${tools}.value)`)
    const first = module.finalize()

    const local = module.declare("Tools")
    module.define(local, [code`const ${local} = 1`])
    const second = module.finalize()

    Assert.equals(first.imports, ["import * as Tools from \"tools\""])
    Assert.equals(first.body, ["use(Tools.value)"])
    Assert.equals(first.declarations, [])
    Assert.isFalse(first.names.has(local))
    Assert.strictEquals(first.names.get(tools), "Tools")
    Assert.equals(second.imports, ["import * as Tools1 from \"tools\""])
    Assert.equals(second.body, ["use(Tools1.value)"])
    Assert.equals(second.declarations.map((declaration) => declaration.fragments), [["const Tools = 1"]])
    Assert.strictEquals(second.names.get(tools), "Tools1")
  })

  it("resolves bindings and dependency order without changing literal text", () => {
    const module = new Module()
    const child = module.declare("Option")
    const parent = module.declare("await")
    Assert.includes(
      Assert.throws(() => String(child), Error).message,
      "Code fragments must be rendered by their module"
    )
    const imported = module.addImport({
      module: "effect/Option",
      kind: "Namespace",
      imported: "*",
      local: "Option",
      typeOnly: false,
      attributes: ""
    })
    module.define(parent, [code`const ${parent} = ${imported}.some(${child})`], [child, imported])
    module.define(child, [code`const ${child} = { Option: "Option" }`])
    const output = module.finalize([parent])
    Assert.equals(output.declarations.map((declaration) => declaration.fragments), [
      ["const Option = { Option: \"Option\" }"],
      ["const await1 = Option1.some(Option)"]
    ])
    Assert.equals(output.roots, ["await1"])
  })

  it("renders shared fragments once per finalization", () => {
    const module = new Module()
    let calls = 0
    const shared = deferred(() => {
      calls++
      return "value"
    })
    let fragment = shared
    for (let i = 0; i < 12; i++) fragment = code`${fragment}${fragment}`
    Assert.strictEquals(module.finalize([fragment]).roots[0], "value".repeat(4096))
    Assert.strictEquals(calls, 1)
    Assert.strictEquals(module.finalize([fragment]).roots[0], "value".repeat(4096))
    Assert.strictEquals(calls, 2)
  })

  it("rejects eager cycles and distinguishes imports requesting the same name", () => {
    const module = new Module()
    const a = module.declare("A")
    const b = module.declare("B")
    module.define(a, [b], [b])
    module.define(b, [a], [a])
    Assert.includes(Assert.throws(() => module.finalize([]), Error).message, "Cyclic initialization dependency")

    const input = {
      module: "one",
      kind: "Namespace" as const,
      imported: "*",
      local: "Value",
      typeOnly: false,
      attributes: ""
    }
    const imports = new Module()
    const first = imports.addImport(input)
    Assert.strictEquals(first, imports.addImport(input))
    const second = imports.addImport({ ...input, module: "two" })
    const output = imports.finalize([code`${first}.value + ${second}.value`])
    Assert.equals(output.roots, ["Value.value + Value1.value"])
    Assert.equals(output.imports, ["import * as Value from \"one\"", "import * as Value1 from \"two\""])
  })

  it("shares import symbols across modules and prints without mutating names", () => {
    const Effect = importNamespace("effect/Effect", "Effect")
    Assert.includes(
      Assert.throws(() => String(Effect), Error).message,
      "Code fragments must be rendered by their module"
    )
    for (const collision of [true, false]) {
      const module = new Module()
      if (collision) module.declare("Effect", { exact: true })
      module.add(code`export const one = ${Effect}.succeed(1)`)
      const name = collision ? "Effect1" : "Effect"
      const expected = `import * as ${name} from "effect/Effect"\n\nexport const one = ${name}.succeed(1)\n`
      Assert.strictEquals(module.print(), expected)
      Assert.strictEquals(module.print(), expected)
    }
    const first = new Module()
    const local = first.declare("Local")
    Assert.includes(
      Assert.throws(() => new Module().finalize([local]), Error).message,
      "Binding belongs to another module"
    )
  })

  it("emits only used imports, groups named imports, and promotes type imports", () => {
    const module = new Module()
    Assert.strictEquals(module.addSideEffect("./setup.ts").addSideEffect("./setup.ts"), module)
    module.addImport({
      module: "unused",
      kind: "Namespace",
      imported: "*",
      local: "Unused",
      typeOnly: false,
      attributes: ""
    })
    const type = importNamed("effect/Option", "Option", { typeOnly: true })
    const some = importNamed("effect/Option", "some")
    const EffectType = importNamespace("effect/Effect", "Effect", { typeOnly: true })
    const EffectValue = importNamespace("effect/Effect", "OtherName")
    const defaultType = importDefault("example", "Example", { typeOnly: true })
    const output = module.finalize([code`${type} ${some} ${EffectType} ${EffectValue} ${defaultType}`])
    Assert.equals(output.imports, [
      "import \"./setup.ts\"",
      "import { type Option, some } from \"effect/Option\"",
      "import * as Effect from \"effect/Effect\"",
      "import type Example from \"example\""
    ])
    Assert.equals(output.roots, ["Option some Effect Effect Example"])
  })

  it("keeps exact names and prevents shadowing along nested scopes", () => {
    const module = new Module(["Client"])
    const outer = module.scope()
    const inner = module.scope(outer)
    const sibling = module.scope()
    const bindings = [
      module.declare("x", { scope: inner }),
      module.declare("x", { scope: outer }),
      module.declare("x"),
      module.declare("x", { scope: sibling }),
      module.declare("user-id"),
      module.declare("globalThis")
    ]
    Assert.equals(module.finalize(bindings).roots, ["x", "x1", "x2", "x", "user_id", "globalThis1"])
    for (const name of ["Client", "x", "default", "invalid-name"]) {
      Assert.includes(
        Assert.throws(() => module.declare(name, { exact: true }), Error).message,
        "Cannot declare exact name"
      )
    }
    const name = module.declare("invalid_name", { exact: true })
    Assert.strictEquals(name.name, "invalid_name")
    Assert.equals(module.finalize([name]).roots, ["invalid_name"])
  })

  it("formats literals, keys, documentation, and indented fragments", () => {
    Assert.equals(["a\"b", -0, NaN, Infinity, -Infinity, -12n, true, null, undefined].map(literal), [
      "\"a\\\"b\"",
      "-0",
      "globalThis.NaN",
      "globalThis.Infinity",
      "-globalThis.Infinity",
      "-12n",
      "true",
      "null",
      "undefined"
    ])
    Assert.equals(["default", "$é", "user-id", "__proto__"].map(propertyKey), [
      "default",
      "$é",
      "\"user-id\"",
      "[\"__proto__\"]"
    ])
    Assert.strictEquals(docComment("one */"), "/** one *\\/ */\n")
    Assert.strictEquals(docComment(" \n"), "")
    const module = new Module()
    Assert.equals(module.finalize([code`values ${[1, null, undefined, false, ["ok"]]}`]).roots, [
      "values 1ok"
    ])
    const fields = join([code`${docComment(["A user.", "", "Has an id."])}id: string`, "age: number"], "\n")
    Assert.strictEquals(module.add(code`interface User {${indent(code`\n${fields}`)}\n}`), module)
    Assert.strictEquals(
      module.print(),
      "interface User {\n  /**\n   * A user.\n   *\n   * Has an id.\n   */\n  id: string\n  age: number\n}\n"
    )
    Assert.includes(
      Assert.throws(() => String(fields), Error).message,
      "Code fragments must be rendered by their module"
    )
  })
})
