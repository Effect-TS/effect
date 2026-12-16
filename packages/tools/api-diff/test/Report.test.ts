import type { ApiDiff } from "@effect/api-diff/Model"
import { renderMarkdownReport } from "@effect/api-diff/Report"
import { describe, it } from "@effect/vitest"
import { Assert } from "effect/testing"

describe("API diff report", () => {
  it("classifies effect/http-api as unstable", () => {
    const diff: ApiDiff = {
      version: 1,
      base: { ref: "base", sha: "a".repeat(40) },
      head: { ref: "head", sha: "b".repeat(40) },
      changes: [{
        id: "http-api-change",
        classification: "api-added",
        confidence: 1,
        headApiId: "effect/http-api#endpoint#value",
        authoritative: true
      }]
    }

    const report = renderMarkdownReport(diff)

    Assert.ok(report.includes("| unstable/http-api | effect/http-api | 1 |"))
    Assert.ok(report.includes("\n## Unstable API changes\n"))
    Assert.ok(!report.includes("\n## Stable API changes\n"))
  })
})
