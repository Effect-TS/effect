import { assert, describe, it } from "@effect/vitest"
import { Pipeable } from "effect"

describe("Pipeable", () => {
  describe("Class", () => {
    it("does not expose inherited pipe to for...in enumeration", () => {
      class Empty extends Pipeable.Class {}
      const instance = new Empty()
      const keys: Array<string> = []
      for (const key in instance) {
        keys.push(key)
      }
      assert.deepStrictEqual(keys, [])
      assert.strictEqual(instance.pipe((value) => value), instance)
    })
  })
})
