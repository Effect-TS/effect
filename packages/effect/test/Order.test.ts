import { describe, it } from "@effect/vitest"
import { Array as Arr, Order, pipe } from "effect"
import { Assert } from "effect/testing"
import { withIgnoredProperties } from "./utils/structFields.ts"

describe("Order", () => {
  it("Struct", () => {
    const O = Order.Struct({ a: Order.String, b: Order.String })
    Assert.strictEquals(O({ a: "a", b: "b" }, { a: "a", b: "c" }), -1)
    Assert.strictEquals(O({ a: "a", b: "b" }, { a: "a", b: "b" }), 0)
    Assert.strictEquals(O({ a: "a", b: "c" }, { a: "a", b: "b" }), 1)
  })

  it("Struct discovers only enumerable own fields and compares symbols after strings", () => {
    const rank = Symbol("rank")
    const O = Order.Struct(withIgnoredProperties({ [rank]: Order.Number, name: Order.String }))
    const first = Object.defineProperties({ name: "a", [rank]: 2 }, {
      name: { enumerable: false },
      [rank]: { enumerable: false }
    })
    const second = { name: "a", [rank]: 1 }

    Assert.strictEquals(O(first, second), 1)
    Assert.strictEquals(O(first, { name: "b", [rank]: 1 }), -1)
  })

  it("Tuple", () => {
    const O = Order.Tuple([Order.String, Order.String])
    Assert.strictEquals(O(["a", "b"], ["a", "c"]), -1)
    Assert.strictEquals(O(["a", "b"], ["a", "b"]), 0)
    Assert.strictEquals(O(["a", "b"], ["a", "a"]), 1)
    Assert.strictEquals(O(["a", "b"], ["b", "a"]), -1)
  })

  it("mapInput", () => {
    const O = Order.mapInput(Order.Number, (s: string) => s.length)
    Assert.strictEquals(O("a", "b"), 0)
    Assert.strictEquals(O("a", "bb"), -1)
    Assert.strictEquals(O("aa", "b"), 1)
  })

  it("Number compares numeric values and treats NaN as the lowest value", () => {
    const O = Order.Number
    Assert.strictEquals(O(1, 1), 0)
    Assert.strictEquals(O(1, 2), -1)
    Assert.strictEquals(O(2, 1), 1)
    Assert.strictEquals(O(0, -0), 0)

    Assert.strictEquals(O(NaN, NaN), 0)
    Assert.strictEquals(O(NaN, 1), -1)
    Assert.strictEquals(O(1, NaN), 1)
  })

  it("Date compares by timestamp", () => {
    const O = Order.Date
    Assert.strictEquals(O(new Date(0), new Date(1)), -1)
    Assert.strictEquals(O(new Date(1), new Date(1)), 0)
    Assert.strictEquals(O(new Date(1), new Date(0)), 1)
  })

  it("clamp keeps values inside inclusive bounds", () => {
    const clamp = Order.clamp(Order.Number)({ minimum: 1, maximum: 10 })
    Assert.strictEquals(clamp(2), 2)
    Assert.strictEquals(clamp(10), 10)
    Assert.strictEquals(clamp(20), 10)
    Assert.strictEquals(clamp(1), 1)
    Assert.strictEquals(clamp(-10), 1)

    Assert.strictEquals(Order.clamp(Order.Number)({ minimum: 1, maximum: 10 })(2), 2)
  })

  it("clamp returns the value itself when it is equal to a bound", () => {
    const O = Order.mapInput(Order.Number, (a: { readonly n: number }) => a.n)
    const minimum = { n: 1 }
    const maximum = { n: 10 }
    const clamp = Order.clamp(O)({ minimum, maximum })
    const atMinimum = { n: 1 }
    const atMaximum = { n: 10 }
    Assert.strictEquals(clamp(atMinimum), atMinimum)
    Assert.strictEquals(clamp(atMaximum), atMaximum)

    const equalMin = { n: 5 }
    const equalMax = { n: 5 }
    const clampEqual = Order.clamp(O)({ minimum: equalMin, maximum: equalMax })
    const atEqual = { n: 5 }
    Assert.strictEquals(clampEqual(atEqual), atEqual)
    Assert.strictEquals(clampEqual({ n: 4 }), equalMin)
    Assert.strictEquals(clampEqual({ n: 6 }), equalMax)
  })

  it("isBetween checks inclusive bounds", () => {
    const between = Order.isBetween(Order.Number)({ minimum: 1, maximum: 10 })
    Assert.isTrue(between(2))
    Assert.isTrue(between(10))
    Assert.isFalse(between(20))
    Assert.isTrue(between(1))
    Assert.isFalse(between(-10))

    Assert.isTrue(Order.isBetween(Order.Number)(2, { minimum: 1, maximum: 10 }))
  })

  it("flip reverses an existing order", () => {
    const O = Order.flip(Order.Number)
    Assert.strictEquals(O(1, 2), 1)
    Assert.strictEquals(O(2, 1), -1)
    Assert.strictEquals(O(2, 2), 0)
  })

  it("isLessThan returns true only for strictly smaller values", () => {
    const lessThan = Order.isLessThan(Order.Number)
    Assert.isTrue(lessThan(0, 1))
    Assert.isFalse(lessThan(1, 1))
    Assert.isFalse(lessThan(2, 1))
  })

  it("isLessThanOrEqualTo returns true for smaller or equal values", () => {
    const lessThanOrEqualTo = Order.isLessThanOrEqualTo(Order.Number)
    Assert.isTrue(lessThanOrEqualTo(0, 1))
    Assert.isTrue(lessThanOrEqualTo(1, 1))
    Assert.isFalse(lessThanOrEqualTo(2, 1))
  })

  it("isGreaterThan returns true only for strictly greater values", () => {
    const greaterThan = Order.isGreaterThan(Order.Number)
    Assert.isFalse(greaterThan(0, 1))
    Assert.isFalse(greaterThan(1, 1))
    Assert.isTrue(greaterThan(2, 1))
  })

  it("isGreaterThanOrEqualTo returns true for greater or equal values", () => {
    const greaterThanOrEqualTo = Order.isGreaterThanOrEqualTo(Order.Number)
    Assert.isFalse(greaterThanOrEqualTo(0, 1))
    Assert.isTrue(greaterThanOrEqualTo(1, 1))
    Assert.isTrue(greaterThanOrEqualTo(2, 1))
  })

  it("min", () => {
    type A = { a: number }
    const min = Order.min(
      pipe(
        Order.Number,
        Order.mapInput((a: A) => a.a)
      )
    )
    Assert.equals(min({ a: 1 }, { a: 2 }), { a: 1 })
    Assert.equals(min({ a: 2 }, { a: 1 }), { a: 1 })
    const first = { a: 1 }
    const second = { a: 1 }
    Assert.equals(min(first, second), first)
  })

  it("max", () => {
    type A = { a: number }
    const max = Order.max(
      pipe(
        Order.Number,
        Order.mapInput((a: A) => a.a)
      )
    )
    Assert.equals(max({ a: 1 }, { a: 2 }), { a: 2 })
    Assert.equals(max({ a: 2 }, { a: 1 }), { a: 2 })
    const first = { a: 1 }
    const second = { a: 1 }
    Assert.equals(max(first, second), first)
  })

  it("combineAll reuses finite criteria across comparisons", () => {
    const O = Order.combineAll([Order.Number].values())
    Assert.strictEquals(O(1, 2), -1)
    Assert.strictEquals(O(1, 2), -1)
  })

  it("combine", () => {
    type T = [number, string]
    const tuples: Array<T> = [
      [2, "c"],
      [1, "b"],
      [2, "a"],
      [1, "c"]
    ]
    const sortByFst = pipe(
      Order.Number,
      Order.mapInput((x: T) => x[0])
    )
    const sortBySnd = pipe(
      Order.String,
      Order.mapInput((x: T) => x[1])
    )
    Assert.equals(Arr.sort(Order.combine(sortByFst, sortBySnd))(tuples), [
      [1, "b"],
      [1, "c"],
      [2, "a"],
      [2, "c"]
    ])
    Assert.equals(Arr.sort(Order.combine(sortBySnd, sortByFst))(tuples), [
      [2, "a"],
      [1, "b"],
      [1, "c"],
      [2, "c"]
    ])
  })
})
