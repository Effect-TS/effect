import { describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { LanguageModel } from "effect/ai"
import { Assert } from "effect/testing"

describe("LanguageModel representation v2", () => {
  it("projects the encoded side before JSON Schema generation", () => {
    Assert.strictEquals(LanguageModel.defaultCodecTransformer(Schema.FiniteFromString).jsonSchema.type, "string")
  })

  it("uses custom JSON Schema compiler annotations in the default transformer", () => {
    const schema = Schema.String.check(Schema.makeFilter<string>((value) => value.length >= 2, {
      representation: {
        id: "test/ai/language-model/minTwoCharacters",
        payload: null
      },
      toJsonSchema: () => ({ minLength: 2 })
    }))

    Assert.equals(LanguageModel.defaultCodecTransformer(schema).jsonSchema, {
      type: "string",
      minLength: 2
    })
  })
})
