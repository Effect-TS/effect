import { describe, it } from "@effect/vitest"
import { SchemaRepresentation } from "effect"
import { Assert } from "effect/testing"

describe("SchemaRepresentation.toMultiDocument", () => {
  it("wraps the root representation and preserves references", () => {
    const reference = { _tag: "String" as const, checks: [] }
    Assert.equals(
      SchemaRepresentation.toMultiDocument({
        representation: { _tag: "Reference", $ref: "Value" },
        references: { Value: reference }
      }),
      {
        representations: [{ _tag: "Reference", $ref: "Value" }],
        references: { Value: reference }
      }
    )
  })
})
