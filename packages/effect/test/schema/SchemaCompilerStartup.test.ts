import { describe, it } from "@effect/vitest"
import { Schema, SchemaParser } from "effect"
import * as Registry from "effect/internal/schema/compilerRegistry"
import { Assert } from "effect/testing"

describe("Schema compiler startup", () => {
  it("allows late global activation without replacing a maker's interpreted entry", async () => {
    const schema = Schema.Struct({ a: Schema.String })
    Assert.equals(SchemaParser.make(schema)({ a: "a" }), { a: "a" })
    const before = Registry.resolve(schema.ast)
    Assert.strictEquals(before.compiled, undefined)
    const unused = Schema.Struct({ a: Schema.Number })
    const make = SchemaParser.make(unused)
    await import("effect/schema/SchemaJITCompiler/enable")
    Assert.strictEquals(Registry.resolve(schema.ast), before)
    Assert.equals(SchemaParser.decodeUnknownSync(schema)({ a: "a" }), { a: "a" })
    Assert.equals(make({ a: 1 }), { a: 1 })
    Assert.strictEquals(Registry.resolve(unused.ast).compiled !== undefined, true)
  })
})
