import { Number, UndefinedOr } from "effect"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("UndefinedOr", () => {
  it("map", () => {
    const f = (a: number) => a + 1
    Assert.strictEquals(UndefinedOr.map(f)(1), 2)
    Assert.strictEquals(UndefinedOr.map(1, f), 2)
    Assert.isUndefined(UndefinedOr.map(f)(undefined))
    Assert.isUndefined(UndefinedOr.map(undefined, f))
  })

  it("match", () => {
    Assert.strictEquals(UndefinedOr.match(1, { onDefined: (a) => a, onUndefined: () => 0 }), 1)
    Assert.strictEquals(UndefinedOr.match(undefined, { onDefined: (a) => a, onUndefined: () => 0 }), 0)
  })

  it("getOrThrowWith", () => {
    Assert.strictEquals(UndefinedOr.getOrThrowWith(1, () => new Error("test")), 1)
    Assert.strictEquals(
      Assert.throws(() => UndefinedOr.getOrThrowWith(undefined, () => new Error("test")), Error).message,
      "test"
    )
  })

  it("getOrThrow returns defined values and throws the default missing error", () => {
    Assert.strictEquals(UndefinedOr.getOrThrow(1), 1)
    Assert.strictEquals(
      Assert.throws(() => UndefinedOr.getOrThrow(undefined), Error).message,
      "getOrThrow called on a undefined"
    )
  })

  it("liftThrowable", () => {
    const f = (a: number) => {
      if (a === 0) {
        throw new Error("test")
      }
      return a + 1
    }
    Assert.strictEquals(UndefinedOr.liftThrowable(f)(1), 2)
    Assert.isUndefined(UndefinedOr.liftThrowable(f)(0))
  })

  it("makeReducer", () => {
    const R = UndefinedOr.makeReducer(Number.ReducerSum)

    Assert.strictEquals(R.combine(1, 2), 3)
    Assert.strictEquals(R.combine(1, undefined), 1)
    Assert.strictEquals(R.combine(undefined, 2), 2)
    Assert.isUndefined(R.combine(undefined, undefined))
  })

  it("makeReducerFailFast", () => {
    const R = UndefinedOr.makeReducerFailFast(Number.ReducerSum)

    Assert.strictEquals(R.combine(1, 2), 3)
    Assert.isUndefined(R.combine(1, undefined))
    Assert.isUndefined(R.combine(undefined, 2))
    Assert.isUndefined(R.combine(undefined, undefined))

    Assert.isUndefined(R.combine(undefined, R.initialValue))
    Assert.isUndefined(R.combine(R.initialValue, undefined))
    Assert.strictEquals(R.combine(1, R.initialValue), 1)
    Assert.strictEquals(R.combine(R.initialValue, 1), 1)

    Assert.isUndefined(R.combineAll([1, undefined, 2]))
    Assert.strictEquals(R.combineAll([1, 2]), 3)
  })
})
