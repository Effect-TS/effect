import { describe, expect, it } from "vitest"
import { compileProofSpec } from "../vendor/src/typescript/proof.ts"

describe("source-preserving dependency contracts", () => {
  it("emits the declared TLA+ contract and translates the real call", () => {
    const source = `
      let value = 0
      /** @tla advance(n) == n + 1 */
      declare function advance(n: number): number
      export function step() {
        value = advance(value)
      }
    `
    const proof = compileProofSpec({ source, fileName: "contract.ts" }).source
    expect(proof).toContain("advance(n) == n + 1")
    expect(proof).toContain("value' = advance(value)")
  })

  it("rejects an undeclared dependency contract instead of inventing semantics", () => {
    const source = `
      let value = 0
      declare function advance(n: number): number
      export function step() {
        value = advance(value)
      }
    `
    expect(() => compileProofSpec({ source, fileName: "missing-contract.ts" })).toThrow(
      /requires a @tla TLA\+ definition/
    )
  })
})
