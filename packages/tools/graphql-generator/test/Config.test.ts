import * as Config from "@effect/graphql-generator/Config"
import { describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"
import { Assert } from "effect/testing"

const example = {
  schema: "./schema/github.graphql",
  documents: ["src/**/*.graphql"],
  scalars: {
    DateTime: "effect/Schema#DateTimeUtcFromString",
    URI: "./scalars.ts#Uri"
  }
} as const

describe("Config", () => {
  it("the config Schema decodes the documented example", () => {
    Assert.equals(Schema.decodeUnknownSync(Config.Config)(example), example)
  })

  it("importExtension is .ts or .js; an empty extension is rejected", () => {
    Assert.isExitSuccess(Schema.decodeUnknownExit(Config.Config)({ ...example, importExtension: ".js" }))
    Assert.isExitFailure(Schema.decodeUnknownExit(Config.Config)({ ...example, importExtension: "" }))
  })

  it("rejects a scalar specifier without a #", () => {
    const exit = Schema.decodeUnknownExit(Config.Config)({ ...example, scalars: { URI: "./scalars.ts" } })
    Assert.isExitFailure(exit)
  })
})
