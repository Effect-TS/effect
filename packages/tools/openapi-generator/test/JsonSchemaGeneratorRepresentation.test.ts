import * as JsonSchemaGenerator from "@effect/openapi-generator/JsonSchemaGenerator"
import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"

describe("JsonSchemaGenerator representation", () => {
  it("preserves patterns in Unicode mode from code generation inputs", () => {
    const generator = JsonSchemaGenerator.make()
    generator.addSchema("Root", { type: "string", pattern: "^a+$" })

    const output = generator.generate("openapi-3.1", {}, false)

    Assert.includes(output, `Schema.isPattern(new globalThis.RegExp("^a+$", "u"))`)
  })

  it("emits only reachable definitions", () => {
    const generator = JsonSchemaGenerator.make()
    generator.addSchema("Root", { $ref: "#/components/schemas/Shared" })

    const output = generator.generate("openapi-3.1", {
      Shared: { type: "string" },
      Unused: { type: "boolean" }
    }, false)

    Assert.strictEquals(
      output,
      `export type Shared = string
export const Shared = Schema.String.annotate({ "identifier": "Shared" })
export type Root = Shared
export const Root = Shared
`
    )
  })
})
