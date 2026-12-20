import { describe, expect, it } from "vitest"
import { compileProofSpec } from "../vendor/src/typescript/proof.ts"

describe("closure-preserving proof translation", () => {
  it("inlines a nested mutating closure with its captured state", () => {
    const proof = compileProofSpec({
      source: `let value = 0\nexport function step() { const go = () => { value = value + 1 }; go() }`,
      fileName: "closure.ts",
    }).source
    expect(proof).toContain("step == value' = value + 1")
  })
})
