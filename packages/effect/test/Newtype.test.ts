import { Equivalence, Newtype, Number, Order } from "effect"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

interface Label extends Newtype.Newtype<"Label", string> {}
interface UserId extends Newtype.Newtype<"UserId", number> {}

const labelIso = Newtype.makeIso<Label>()
const userIdIso = Newtype.makeIso<UserId>()

describe("value", () => {
  it("returns the underlying carrier value", () => {
    const label = labelIso.set("a")
    Assert.strictEquals(Newtype.value(label), "a")
  })

  it("is an identity function at runtime", () => {
    const raw = "test"
    const label = labelIso.set(raw)
    Assert.strictEquals(Newtype.value(label), raw)
  })
})

describe("makeIso", () => {
  it("set wraps and get unwraps roundtrip", () => {
    const label = labelIso.set("roundtrip")
    Assert.strictEquals(labelIso.get(label), "roundtrip")
  })

  it("preserves the value through wrap/unwrap", () => {
    const original = "preserve"
    Assert.strictEquals(labelIso.get(labelIso.set(original)), original)
  })
})

describe("makeEquivalence", () => {
  const eq = Newtype.makeEquivalence<Label>(Equivalence.String)

  it("returns true for equal values", () => {
    Assert.isTrue(eq(labelIso.set("a"), labelIso.set("a")))
  })

  it("returns false for different values", () => {
    Assert.isFalse(eq(labelIso.set("a"), labelIso.set("b")))
  })
})

describe("makeOrder", () => {
  const ord = Newtype.makeOrder<UserId>(Order.Number)

  it("orders a lower carrier number before a higher one", () => {
    Assert.strictEquals(ord(userIdIso.set(1), userIdIso.set(2)), -1)
  })

  it("orders a higher carrier number after a lower one", () => {
    Assert.strictEquals(ord(userIdIso.set(2), userIdIso.set(1)), 1)
  })

  it("treats equal carrier numbers as equivalent", () => {
    Assert.strictEquals(ord(userIdIso.set(5), userIdIso.set(5)), 0)
  })
})

describe("makeCombiner", () => {
  const combiner = Newtype.makeCombiner<UserId>(Number.ReducerSum)

  it("combines two newtype values", () => {
    const result = combiner.combine(userIdIso.set(10), userIdIso.set(20))
    Assert.strictEquals(Newtype.value(result), 30)
  })
})

describe("makeReducer", () => {
  const reducer = Newtype.makeReducer<UserId>(Number.ReducerSum)

  it("reduces a collection of newtype values", () => {
    const result = reducer.combineAll([userIdIso.set(1), userIdIso.set(2), userIdIso.set(3)])
    Assert.strictEquals(Newtype.value(result), 6)
  })

  it("uses the lifted initial value for an empty collection", () => {
    const result = reducer.combineAll([])
    Assert.strictEquals(Newtype.value(result), 0)
  })

  it("combines two newtype values using the carrier reducer", () => {
    const result = reducer.combine(userIdIso.set(10), userIdIso.set(5))
    Assert.strictEquals(Newtype.value(result), 15)
  })
})
