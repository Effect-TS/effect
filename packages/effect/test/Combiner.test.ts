import { Combiner, Number, String } from "effect"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("Combiner", () => {
  it("flip", () => {
    const C = Combiner.flip(String.ReducerConcat)
    Assert.strictEquals(C.combine("a", "b"), "ba")
  })

  it("min", () => {
    const C = Combiner.min(Number.Order)
    Assert.strictEquals(C.combine(1, 2), 1)
    Assert.strictEquals(C.combine(2, 1), 1)
  })

  it("max", () => {
    const C = Combiner.max(Number.Order)
    Assert.strictEquals(C.combine(1, 2), 2)
    Assert.strictEquals(C.combine(2, 1), 2)
  })

  it("first", () => {
    const C = Combiner.first<number>()
    Assert.strictEquals(C.combine(1, 2), 1)
  })

  it("last", () => {
    const C = Combiner.last<number>()
    Assert.strictEquals(C.combine(1, 2), 2)
  })

  it("constant", () => {
    const C = Combiner.constant(0)
    Assert.strictEquals(C.combine(1, 2), 0)
  })

  it("intercalate", () => {
    const C = Combiner.intercalate("+")(String.ReducerConcat)
    Assert.strictEquals(C.combine("a", "b"), "a+b")
  })
})
