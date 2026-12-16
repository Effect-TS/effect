import { Ordering } from "effect"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("Ordering", () => {
  it("Reducer", () => {
    const R = Ordering.Reducer

    Assert.equals(R.combine(-1, 1), -1)
    Assert.equals(R.combine(1, -1), 1)
    Assert.equals(R.combine(1, 1), 1)
    Assert.equals(R.combine(0, 0), 0)
    Assert.equals(R.combine(0, 1), 1)
    Assert.equals(R.combine(1, 0), 1)
    Assert.equals(R.combine(0, -1), -1)
    Assert.equals(R.combine(-1, 0), -1)
  })

  it("reverse flips less-than and greater-than and leaves equal unchanged", () => {
    Assert.equals(Ordering.reverse(-1), 1)
    Assert.equals(Ordering.reverse(1), -1)
    Assert.equals(Ordering.reverse(0), 0)
  })

  it("match selects the branch for the ordering in both data-first and data-last forms", () => {
    const toMessage = Ordering.match({
      onLessThan: () => "less than",
      onEqual: () => "equal",
      onGreaterThan: () => "greater than"
    })

    Assert.equals(toMessage(-1), "less than")
    Assert.equals(toMessage(0), "equal")
    Assert.equals(toMessage(1), "greater than")

    Assert.equals(
      Ordering.match(1, { onLessThan: () => "l", onEqual: () => "e", onGreaterThan: () => "g" }),
      "g"
    )
  })
})
