import * as Boolean from "effect/Boolean"
import { pipe } from "effect/Function"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("Boolean", () => {
  it("re-exports the global Boolean constructor", () => {
    Assert.strictEquals(Boolean.Boolean, globalThis.Boolean)
  })
})

describe("isBoolean", () => {
  it("returns true for boolean values", () => {
    Assert.isTrue(Boolean.isBoolean(true))
    Assert.isTrue(Boolean.isBoolean(false))
  })

  it("returns false for non-boolean values", () => {
    Assert.isFalse(Boolean.isBoolean(0))
    Assert.isFalse(Boolean.isBoolean(1))
    Assert.isFalse(Boolean.isBoolean("true"))
    Assert.isFalse(Boolean.isBoolean(null))
    Assert.isFalse(Boolean.isBoolean(undefined))
  })
})

describe("match", () => {
  const options = {
    onFalse: () => "false" as const,
    onTrue: () => "true" as const
  }

  it("calls onTrue when value is true (data-first)", () => {
    Assert.strictEquals(Boolean.match(true, options), "true")
  })

  it("calls onFalse when value is false (data-first)", () => {
    Assert.strictEquals(Boolean.match(false, options), "false")
  })

  it("works in data-last (pipeable) form", () => {
    Assert.strictEquals(pipe(true, Boolean.match(options)), "true")
    Assert.strictEquals(pipe(false, Boolean.match(options)), "false")
  })
})

describe("Order", () => {
  it("false < true", () => {
    Assert.strictEquals(Boolean.Order(false, true), -1)
  })

  it("true > false", () => {
    Assert.strictEquals(Boolean.Order(true, false), 1)
  })

  it("equal values return 0", () => {
    Assert.strictEquals(Boolean.Order(true, true), 0)
    Assert.strictEquals(Boolean.Order(false, false), 0)
  })
})

describe("Equivalence", () => {
  it("returns true for equal booleans", () => {
    Assert.isTrue(Boolean.Equivalence(true, true))
    Assert.isTrue(Boolean.Equivalence(false, false))
  })

  it("returns false for different booleans", () => {
    Assert.isFalse(Boolean.Equivalence(true, false))
    Assert.isFalse(Boolean.Equivalence(false, true))
  })
})

describe("not", () => {
  it("negates the value", () => {
    Assert.isFalse(Boolean.not(true))
    Assert.isTrue(Boolean.not(false))
  })
})

describe("and", () => {
  it("truth table (data-first)", () => {
    Assert.isTrue(Boolean.and(true, true))
    Assert.isFalse(Boolean.and(true, false))
    Assert.isFalse(Boolean.and(false, true))
    Assert.isFalse(Boolean.and(false, false))
  })

  it("supports data-last form with the pipe value as the left operand", () => {
    Assert.isTrue(pipe(true, Boolean.and(true)))
    Assert.isFalse(pipe(true, Boolean.and(false)))
  })
})

describe("nand", () => {
  it("truth table (data-first)", () => {
    Assert.isFalse(Boolean.nand(true, true))
    Assert.isTrue(Boolean.nand(true, false))
    Assert.isTrue(Boolean.nand(false, true))
    Assert.isTrue(Boolean.nand(false, false))
  })

  it("supports data-last form with the pipe value as the left operand", () => {
    Assert.isFalse(pipe(true, Boolean.nand(true)))
    Assert.isTrue(pipe(false, Boolean.nand(false)))
  })
})

describe("or", () => {
  it("truth table (data-first)", () => {
    Assert.isTrue(Boolean.or(true, true))
    Assert.isTrue(Boolean.or(true, false))
    Assert.isTrue(Boolean.or(false, true))
    Assert.isFalse(Boolean.or(false, false))
  })

  it("supports data-last form with the pipe value as the left operand", () => {
    Assert.isTrue(pipe(false, Boolean.or(true)))
    Assert.isFalse(pipe(false, Boolean.or(false)))
  })
})

describe("nor", () => {
  it("truth table (data-first)", () => {
    Assert.isFalse(Boolean.nor(true, true))
    Assert.isFalse(Boolean.nor(true, false))
    Assert.isFalse(Boolean.nor(false, true))
    Assert.isTrue(Boolean.nor(false, false))
  })

  it("supports data-last form with the pipe value as the left operand", () => {
    Assert.isFalse(pipe(true, Boolean.nor(true)))
    Assert.isTrue(pipe(false, Boolean.nor(false)))
  })
})

describe("xor", () => {
  it("truth table (data-first)", () => {
    Assert.isFalse(Boolean.xor(true, true))
    Assert.isTrue(Boolean.xor(true, false))
    Assert.isTrue(Boolean.xor(false, true))
    Assert.isFalse(Boolean.xor(false, false))
  })

  it("supports data-last form with the pipe value as the left operand", () => {
    Assert.isTrue(pipe(true, Boolean.xor(false)))
    Assert.isFalse(pipe(false, Boolean.xor(false)))
  })
})

describe("eqv", () => {
  it("truth table (data-first)", () => {
    Assert.isTrue(Boolean.eqv(true, true))
    Assert.isFalse(Boolean.eqv(true, false))
    Assert.isFalse(Boolean.eqv(false, true))
    Assert.isTrue(Boolean.eqv(false, false))
  })

  it("supports data-last form with the pipe value as the left operand", () => {
    Assert.isTrue(pipe(true, Boolean.eqv(true)))
    Assert.isFalse(pipe(true, Boolean.eqv(false)))
  })
})

describe("implies", () => {
  it("truth table (data-first)", () => {
    Assert.isTrue(Boolean.implies(true, true))
    Assert.isFalse(Boolean.implies(true, false))
    Assert.isTrue(Boolean.implies(false, true))
    Assert.isTrue(Boolean.implies(false, false))
  })

  it("supports data-last form with the pipe value as the left operand", () => {
    Assert.isFalse(pipe(true, Boolean.implies(false)))
    Assert.isTrue(pipe(false, Boolean.implies(false)))
  })
})

describe("every", () => {
  it("returns true when all elements are true", () => {
    Assert.isTrue(Boolean.every([true, true, true]))
  })

  it("returns false when any element is false", () => {
    Assert.isFalse(Boolean.every([true, false, true]))
  })

  it("returns true for empty collection", () => {
    Assert.isTrue(Boolean.every([]))
  })

  it("short-circuits on first false", () => {
    const iterable: Iterable<boolean> = {
      [Symbol.iterator]: function*() {
        yield true
        yield false
        throw new Error("should not reach here")
      }
    }
    Assert.isFalse(Boolean.every(iterable))
  })
})

describe("some", () => {
  it("returns true when any element is true", () => {
    Assert.isTrue(Boolean.some([true, false, false]))
  })

  it("returns false when all elements are false", () => {
    Assert.isFalse(Boolean.some([false, false, false]))
  })

  it("returns false for empty collection", () => {
    Assert.isFalse(Boolean.some([]))
  })

  it("short-circuits on first true", () => {
    const iterable: Iterable<boolean> = {
      [Symbol.iterator]: function*() {
        yield false
        yield true
        throw new Error("should not reach here")
      }
    }
    Assert.isTrue(Boolean.some(iterable))
  })
})

describe("ReducerAnd", () => {
  it("initialValue is true (identity for AND)", () => {
    Assert.strictEquals(Boolean.ReducerAnd.initialValue, true)
  })

  it("truth table", () => {
    Assert.isTrue(Boolean.ReducerAnd.combine(true, true))
    Assert.isFalse(Boolean.ReducerAnd.combine(true, false))
    Assert.isFalse(Boolean.ReducerAnd.combine(false, true))
    Assert.isFalse(Boolean.ReducerAnd.combine(false, false))
  })
})

describe("ReducerOr", () => {
  it("initialValue is false (identity for OR)", () => {
    Assert.strictEquals(Boolean.ReducerOr.initialValue, false)
  })

  it("truth table", () => {
    Assert.isTrue(Boolean.ReducerOr.combine(true, true))
    Assert.isTrue(Boolean.ReducerOr.combine(true, false))
    Assert.isTrue(Boolean.ReducerOr.combine(false, true))
    Assert.isFalse(Boolean.ReducerOr.combine(false, false))
  })
})
