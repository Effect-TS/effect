import { describe, it } from "@effect/vitest"
import { Array as Arr } from "effect"
import { Assert } from "effect/testing"

const input = [1, 2, 3]

describe("Array NaN indexes", () => {
  it("rejects NaN in get", () => {
    Assert.isNone(Arr.get(input, Number.NaN))
  })

  it("rejects NaN in getUnsafe", () => {
    Assert.match(Assert.throws(() => Arr.getUnsafe(input, Number.NaN), Error).message, /Index out of bounds/)
  })

  it("rejects NaN in insertAt", () => {
    Assert.isNone(Arr.insertAt(input, Number.NaN, 4))
  })

  it("rejects NaN in replace", () => {
    Assert.isNone(Arr.replace(input, Number.NaN, 4))
  })

  it("rejects NaN in modify", () => {
    Assert.isNone(Arr.modify(input, Number.NaN, (n) => n * 2))
  })

  it("treats removing NaN as an out-of-bounds no-op", () => {
    Assert.equals(Arr.remove(input, Number.NaN), input)
  })
})

describe("Array fractional indexes", () => {
  it("floors the index in replace", () => {
    Assert.some(Arr.replace(input, 1.5, 4), [1, 4, 3])
  })

  it("floors the index in modify", () => {
    Assert.some(Arr.modify(input, 1.5, (n) => n * 2), [1, 4, 3])
  })
})
