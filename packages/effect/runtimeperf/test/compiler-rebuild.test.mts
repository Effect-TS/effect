import assert from "node:assert/strict"
import { describe, it } from "node:test"
import * as cases from "../suites/compiler-rebuild/fixtures/interpreted.ts"
import { loadRegistry, selectFixtures } from "../utils.mts"

describe("compiler-rebuild codec benchmarks", () => {
  it("pairs 32-field decoding and encoding in each Effect execution mode", () => {
    const { fixtures } = loadRegistry()
    for (const [preset, path] of [["codec", "valid"], ["codec-errors", "invalid"]]) {
      const selected = selectFixtures(fixtures, { target: "compiler-rebuild", preset })
      assert.equal(selected.length, 6)
      for (const family of ["interpreted", "jit", "aot"]) {
        const pair = selected.filter((fixture) => fixture.family === family)
        assert.deepEqual(pair.map((fixture) => fixture.operation).sort(), ["decode", "encode"])
        assert.ok(pair.every((fixture) => fixture.size === 32 && fixture.path === path))
      }
    }
  })

  it("rejects success, unrelated exceptions and wrong Schema issues in invalid cases", () => {
    const encode = cases.transformEncodeInvalidLast()
    for (
      const result of [
        cases.transformEncode().run(),
        new TypeError("unexpected failure"),
        cases.parseInvalid().run(),
        cases.transformDecodeInvalidLast().run()
      ]
    ) {
      assert.throws(() => encode.validate(result), assert.AssertionError)
    }
  })
})
