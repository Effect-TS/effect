import { compileProofSpec } from "#tla/proof"
import { describe, expect, it } from "vitest"

describe("source-reachable proof translation", () => {
  it("translates an imported implementation body instead of treating it as a stub", () => {
    const source = `
      import { advance } from "./dependency.ts"
      let value = 0
      export function step() {
        value = advance(value)
      }
    `
    const proof = compileProofSpec({
      source,
      fileName: "root.ts",
      files: new Map([
        ["dependency.ts", "export function advance(n: number): number { return n + 1 }"]
      ])
    }).source
    expect(proof).toContain("advance(n) == n + 1")
    expect(proof).toContain("value' = advance(value)")
    expect(proof).not.toContain("CHOOSE")
  })

  it("indexes imported arrow-function implementations", () => {
    const proof = compileProofSpec({
      source:
        `import { advance } from "./dependency.ts"\nlet value = 0\nexport function step() { value = advance(value) }`,
      fileName: "root.ts",
      files: new Map([["dependency.ts", "export const advance = (n: number): number => n + 1"]])
    }).source
    expect(proof).toContain("advance(n) == n + 1")
  })

  it("translates imported constant initializers used by a dependency", () => {
    const proof = compileProofSpec({
      source:
        `import { advance } from "./dependency.ts"\nlet value = 0\nexport function step() { value = advance(value) }`,
      fileName: "root.ts",
      files: new Map([[
        "dependency.ts",
        "const offset = 1\nexport function advance(n: number): number { return n + offset }"
      ]])
    }).source
    expect(proof).toContain("offset == 1")
    expect(proof).toContain("advance(n) == n + offset")
  })
})
