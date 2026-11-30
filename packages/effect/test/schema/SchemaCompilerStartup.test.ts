import { assert, describe, it } from "@effect/vitest"
import { Schema, SchemaParser } from "effect"
import * as Registry from "effect/internal/schema/compilerRegistry"
import * as SchemaAOTCompiler from "effect/schema/SchemaAOTCompiler"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

describe("Schema compiler startup", () => {
  it("allows late global activation without replacing a maker's interpreted entry", async () => {
    const schema = Schema.Struct({ a: Schema.String })
    assert.deepStrictEqual(SchemaParser.make(schema)({ a: "a" }), { a: "a" })
    const before = Registry.resolve(schema.ast)
    assert.strictEqual(before.compiled, undefined)
    const unused = Schema.Struct({ a: Schema.Number })
    const make = SchemaParser.make(unused)
    await import("effect/schema/SchemaJITCompiler/enable")
    assert.strictEqual(Registry.resolve(schema.ast), before)
    assert.deepStrictEqual(SchemaParser.decodeUnknownSync(schema)({ a: "a" }), { a: "a" })
    assert.deepStrictEqual(make({ a: 1 }), { a: 1 })
    assert.strictEqual(Registry.resolve(unused.ast).compiled !== undefined, true)
  })

  it("installs AOT dependencies without invoking global JIT, replacing interpreted entries", async () => {
    await import("effect/schema/SchemaJITCompiler/enable")
    const interpreted = Schema.Struct({ value: Schema.String })
    const uncached = Schema.Struct({ value: Schema.Number })
    const before = Registry.set(interpreted.ast, undefined)
    const parent = Schema.Struct({ interpreted, uncached })
    const directory = mkdtempSync(fileURLToPath(new URL("../../.schema-aot-startup-test-", import.meta.url)))
    const originalFunction = globalThis.Function
    let constructions = 0
    try {
      const file = join(directory, "parent.mjs")
      writeFileSync(file, SchemaAOTCompiler.compile([{ ast: parent.ast, operations: ["decode"] }]))
      const generated = await import(pathToFileURL(file).href)
      globalThis.Function = (() => {
        constructions++
        throw new Error("dynamic function construction blocked")
      }) as any
      generated.install([parent.ast])
      assert.strictEqual(constructions, 0)
      assert.notStrictEqual(Registry.resolve(interpreted.ast), before)
      assert.strictEqual(typeof Registry.resolve(interpreted.ast).compiled, "function")
      assert.strictEqual(typeof Registry.resolve(uncached.ast).compiled, "function")
      assert.deepStrictEqual(
        SchemaParser.decodeUnknownSync(parent)({ interpreted: { value: "a" }, uncached: { value: 1 } }),
        { interpreted: { value: "a" }, uncached: { value: 1 } }
      )
      assert.strictEqual(constructions, 0)
    } finally {
      globalThis.Function = originalFunction
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
