import { describe, expect, it } from "vitest"
import { compileProofSpec } from "../vendor/src/typescript/proof.ts"

describe("closure-preserving proof translation", () => {
  it("inlines a nested mutating closure with its captured state", () => {
    const proof = compileProofSpec({
      source: `let value = 0\nexport function step() { const go = () => { value = value + 1 }; go() }`,
      fileName: "closure.ts"
    }).source
    expect(proof).toContain("step == value' = value + 1")
  })

  it("emits a recursive operator for a source-defined pure recursion", () => {
    const proof = compileProofSpec({
      source: `
        let value = 0
        function count(n: number): number {
          return n === 0 ? 0 : count(n - 1) + 1
        }
        export function step() { value = count(3) }
      `,
      fileName: "recursive.ts"
    }).source
    expect(proof).toContain("RECURSIVE count(_)")
    expect(proof).toContain("count(n) == IF n = 0 THEN 0 ELSE count(n - 1) + 1")
    expect(proof).toContain("value' = count(3)")
  })

  it("preserves recursion in a local closure value", () => {
    const proof = compileProofSpec({
      source: `
        let value = 0
        let offset = 1
        export function step() {
          const count = (n: number): number => n === 0 ? offset : count(n - 1) + 1
          value = count(3)
        }
      `,
      fileName: "local-recursive.ts"
    }).source
    expect(proof).toContain("RECURSIVE count(_)")
    expect(proof).toContain("count(n) == IF n = 0 THEN offset ELSE count(n - 1) + 1")
    expect(proof).toContain("value' = count(3)")
  })

  it("rejects recursive state-writing closures instead of dropping the call", () => {
    expect(() =>
      compileProofSpec({
        source: `
          let value = 0
          export function step() {
            const go = () => { value = value + 1; go() }
            go()
          }
        `,
        fileName: "recursive-mutating.ts"
      })
    ).toThrow(/calls itself/)
  })

  it("rejects a recursive closure with a computed mutable capture", () => {
    expect(() =>
      compileProofSpec({
        source: `
          let value = 0
          export function step() {
            let offset = 1
            offset = offset + 1
            const count = (n: number): number => n === 0 ? offset : count(n - 1) + 1
            value = count(3)
          }
        `,
        fileName: "recursive-capture.ts"
      })
    ).toThrow(/computed local value/)
  })
})
