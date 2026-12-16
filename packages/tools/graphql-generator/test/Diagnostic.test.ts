import { parse } from "@effect/graphql-generator/internal/Parser"
import { describe, it } from "@effect/vitest"
import * as Result from "effect/Result"
import { Assert } from "effect/testing"
import { assertDiagnostic, source } from "./utils/ast.ts"

const failure = (body: string, path?: string) => {
  const result = parse(source(body, path))
  Assert.ok(Result.isFailure(result), "expected a diagnostic")
  return result.failure
}

describe("Diagnostic", () => {
  it("is a tagged error carrying the source path", () => {
    const diagnostic = failure("{", "queries/viewer.graphql")
    Assert.strictEquals(diagnostic._tag, "Diagnostic")
    Assert.strictEquals(diagnostic.path, "queries/viewer.graphql")
    Assert.instanceOf(diagnostic, Error)
  })

  it("columns count UTF-16 code units", () => {
    assertDiagnostic("{ f(s: \"😀\") ? }", { line: 1, column: 14, message: "Unexpected character: \"?\"." })
  })

  it("code frame shows the neighbouring lines and a caret under the column", () => {
    const diagnostic = failure("query Q {\n  a(b: )\n}")
    Assert.strictEquals(diagnostic.line, 2)
    Assert.strictEquals(diagnostic.column, 8)
    Assert.strictEquals(diagnostic.message, "Unexpected \")\".")
    Assert.strictEquals(
      diagnostic.codeFrame,
      [
        "1 | query Q {",
        "2 |   a(b: )",
        "  |        ^",
        "3 | }"
      ].join("\n")
    )
  })

  it("code frame right-aligns line numbers of different widths", () => {
    const body = ["{", "  a", "  b", "  c", "  d", "  e", "  f", "  g", "  h", "  ?"].join("\n")
    const diagnostic = failure(body)
    Assert.strictEquals(diagnostic.line, 10)
    Assert.strictEquals(diagnostic.column, 3)
    Assert.strictEquals(diagnostic.codeFrame, [" 9 |   h", "10 |   ?", "   |   ^"].join("\n"))
  })
})
