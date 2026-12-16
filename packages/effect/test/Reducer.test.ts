import { Reducer, String } from "effect"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("Combiner", () => {
  it("flip", () => {
    const R = Reducer.flip(String.ReducerConcat)
    Assert.strictEquals(R.combine("a", "b"), "ba")
    Assert.strictEquals(R.initialValue, "")
    Assert.strictEquals(R.combineAll(["a", "b", "c"]), "cba")
  })
})
