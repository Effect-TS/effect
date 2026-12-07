import { prettyJson } from "@effect/api-diff/Json"
import { assert, describe, it } from "@effect/vitest"
import { vi } from "vitest"

describe("Json", () => {
  it("falls back to compact JSON when pretty-printing exceeds the max string length", () => {
    const stringify = JSON.stringify
    const spy = vi.spyOn(JSON, "stringify").mockImplementation((value: unknown, replacer?: any, space?: any) => {
      if (space !== undefined) {
        throw new RangeError("Invalid string length")
      }
      return stringify(value, replacer, space)
    })
    try {
      assert.strictEqual(prettyJson({ ok: true }), "{\"ok\":true}\n")
    } finally {
      spy.mockRestore()
    }
  })
})
