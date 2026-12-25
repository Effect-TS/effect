import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import * as Typeahead from "effect/ui/kit/Typeahead"

const indexes = (items: ReadonlyArray<Typeahead.Item>, keys: string) => {
  let state = Typeahead.initial
  let index = -1
  return Array.from(keys, (key) => {
    ;({ state, index } = Typeahead.step(state, key, items, index))
    return index
  })
}

describe("Typeahead", () => {
  it("finds a label typed without its accents, in either Unicode form, and tells spaces and punctuation apart", () => {
    const cities = ["Zürich", "Oslo", "E\u0301vora", "Évreux"].map((label) => ({ label }))
    assert.deepStrictEqual(indexes(cities, "evo"), [2, 2, 2])
    assert.deepStrictEqual(indexes(cities, "évr"), [2, 2, 3])
    assert.deepStrictEqual(indexes(cities, "ZU"), [0, 0])
    assert.deepStrictEqual(indexes([{ label: "Newark" }, { label: "New York" }], "new y"), [0, 0, 0, 1, 1])
    assert.deepStrictEqual(indexes([{ label: "None" }, { label: "(none)" }], "("), [1])
  })

  it("repeating a letter cycles its matches unless a label starts with that letter doubled", () => {
    const fruits = [{ label: "Apple" }, { label: "Avocado" }, { label: "Eel" }]
    assert.deepStrictEqual(indexes(fruits, "aaa"), [0, 1, 0])
    assert.deepStrictEqual(
      indexes([{ label: "Aaron" }, { label: "Apple" }], "aa"),
      [0, 0]
    )
  })

  it.effect("WaitReset waits 750 ms by default", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(Typeahead.WaitReset.make().effect)
      yield* TestClock.adjust("749 millis")
      assert.isUndefined(fiber.pollUnsafe())
      yield* TestClock.adjust("1 millis")
      assert.isDefined(fiber.pollUnsafe())
    }))
})
