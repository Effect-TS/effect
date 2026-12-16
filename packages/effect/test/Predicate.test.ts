import { describe, it } from "@effect/vitest"
import { Function as Fun, pipe, Predicate } from "effect"
import { Assert } from "effect/testing"
import { withIgnoredProperties } from "./utils/structFields.ts"

const isPositive: Predicate.Predicate<number> = (n) => n > 0
const isNegative: Predicate.Predicate<number> = (n) => n < 0
const isLessThan2: Predicate.Predicate<number> = (n) => n < 2
const isString: Predicate.Refinement<unknown, string> = (u: unknown): u is string => typeof u === "string"

interface NonEmptyStringBrand {
  readonly NonEmptyString: unique symbol
}

type NonEmptyString = string & NonEmptyStringBrand

const isNonEmptyString: Predicate.Refinement<string, NonEmptyString> = (s): s is NonEmptyString => s.length > 0

describe("compose", () => {
  it("composes refinements to narrow through both checks", () => {
    const refinement = pipe(isString, Predicate.compose(isNonEmptyString))

    Assert.isTrue(refinement("a"))
    Assert.isFalse(refinement(null))
    Assert.isFalse(refinement(""))
  })

  it("composes a refinement with a predicate", () => {
    const isLong = (s: string) => s.length > 2
    const refinement = Predicate.compose(isString, isLong)

    Assert.isTrue(refinement("abcd"))
    Assert.isFalse(refinement("a"))
    Assert.isFalse(refinement(1))
  })
})

describe("mapInput", () => {
  it("maps input before applying the predicate (curried)", () => {
    type A = { readonly a: number }
    const predicate = pipe(
      isPositive,
      Predicate.mapInput((a: A) => a.a)
    )

    Assert.isFalse(predicate({ a: -1 }))
    Assert.isFalse(predicate({ a: 0 }))
    Assert.isTrue(predicate({ a: 1 }))
  })

  it("maps input before applying the predicate (uncurried)", () => {
    type A = { readonly a: number }
    const predicate = Predicate.mapInput(isPositive, (a: A) => a.a)

    Assert.isFalse(predicate({ a: -1 }))
    Assert.isFalse(predicate({ a: 0 }))
    Assert.isTrue(predicate({ a: 1 }))
  })
})

describe("Tuple", () => {
  it("returns true only when all element predicates succeed", () => {
    const p = Predicate.Tuple([isPositive, isNegative])

    Assert.isTrue(p([1, -1]))
    Assert.isFalse(p([1, 1]))
    Assert.isFalse(p([-1, -1]))
    Assert.isFalse(p([-1, 1]))
  })

  it("stops checking after the first failing predicate", () => {
    let calls = 0
    const first = (_: number) => {
      calls += 1
      return false
    }
    const second = (_: number) => {
      calls += 1
      return true
    }

    const p = Predicate.Tuple([first, second])

    Assert.isFalse(p([1, 2]))
    Assert.strictEquals(calls, 1)
  })
})

describe("Struct", () => {
  it("discovers enumerable own fields and reads non-enumerable input fields", () => {
    const rank = Symbol("rank")
    const check = Predicate.Struct(withIgnoredProperties({ name: Predicate.isString, [rank]: Predicate.isNumber }))
    const input = Object.defineProperties({ name: "a", [rank]: 1 }, {
      name: { enumerable: false },
      [rank]: { enumerable: false }
    })

    Assert.isTrue(check(input))
    Assert.isFalse(check({ name: "a", [rank]: "invalid" }))
    Assert.isFalse(check({ name: 1, [rank]: 1 }))
  })

  it("returns true only when all field predicates succeed", () => {
    const p = Predicate.Struct({ a: isPositive, b: isNegative })

    Assert.isTrue(p({ a: 1, b: -1 }))
    Assert.isFalse(p({ a: 1, b: 1 }))
    Assert.isFalse(p({ a: -1, b: -1 }))
    Assert.isFalse(p({ a: -1, b: 1 }))
  })

  it("ignores extra keys and stops at first failing field", () => {
    let calls = 0
    const first = (_: number) => {
      calls += 1
      return false
    }
    const second = (_: string) => {
      calls += 1
      return true
    }

    const p = Predicate.Struct({ a: first, b: second })

    Assert.isFalse(p({ a: 1, b: "ok", extra: true } as any))
    Assert.strictEquals(calls, 1)
  })
})

describe("not", () => {
  it("negates the underlying predicate", () => {
    const p = Predicate.not(isPositive)

    Assert.isFalse(p(1))
    Assert.isTrue(p(0))
    Assert.isTrue(p(-1))
  })
})

describe("or", () => {
  it("returns true when either predicate is true", () => {
    const p = pipe(isPositive, Predicate.or(isNegative))

    Assert.isTrue(p(-1))
    Assert.isTrue(p(1))
    Assert.isFalse(p(0))
  })
})

describe("and", () => {
  it("returns true only when both predicates are true", () => {
    const p = pipe(isPositive, Predicate.and(isLessThan2))

    Assert.isTrue(p(1))
    Assert.isFalse(p(-1))
    Assert.isFalse(p(3))
  })
})

describe("xor", () => {
  it("returns true only when exactly one predicate is true", () => {
    Assert.isFalse(pipe(Fun.constTrue, Predicate.xor(Fun.constTrue))(null))
    Assert.isTrue(pipe(Fun.constTrue, Predicate.xor(Fun.constFalse))(null))
    Assert.isTrue(pipe(Fun.constFalse, Predicate.xor(Fun.constTrue))(null))
    Assert.isFalse(pipe(Fun.constFalse, Predicate.xor(Fun.constFalse))(null))
  })
})

describe("eqv", () => {
  it("returns true when both predicates agree", () => {
    Assert.isTrue(pipe(Fun.constTrue, Predicate.eqv(Fun.constTrue))(null))
    Assert.isFalse(pipe(Fun.constTrue, Predicate.eqv(Fun.constFalse))(null))
    Assert.isFalse(pipe(Fun.constFalse, Predicate.eqv(Fun.constTrue))(null))
    Assert.isTrue(pipe(Fun.constFalse, Predicate.eqv(Fun.constFalse))(null))
  })
})

describe("implies", () => {
  it("returns true when antecedent is false or consequent is true", () => {
    Assert.isTrue(pipe(Fun.constTrue, Predicate.implies(Fun.constTrue))(null))
    Assert.isFalse(pipe(Fun.constTrue, Predicate.implies(Fun.constFalse))(null))
    Assert.isTrue(pipe(Fun.constFalse, Predicate.implies(Fun.constTrue))(null))
    Assert.isTrue(pipe(Fun.constFalse, Predicate.implies(Fun.constFalse))(null))
  })
})

describe("nor", () => {
  it("returns true only when both predicates are false", () => {
    Assert.isFalse(pipe(Fun.constTrue, Predicate.nor(Fun.constTrue))(null))
    Assert.isFalse(pipe(Fun.constTrue, Predicate.nor(Fun.constFalse))(null))
    Assert.isFalse(pipe(Fun.constFalse, Predicate.nor(Fun.constTrue))(null))
    Assert.isTrue(pipe(Fun.constFalse, Predicate.nor(Fun.constFalse))(null))
  })
})

describe("nand", () => {
  it("returns false only when both predicates are true", () => {
    Assert.isFalse(pipe(Fun.constTrue, Predicate.nand(Fun.constTrue))(null))
    Assert.isTrue(pipe(Fun.constTrue, Predicate.nand(Fun.constFalse))(null))
    Assert.isTrue(pipe(Fun.constFalse, Predicate.nand(Fun.constTrue))(null))
    Assert.isTrue(pipe(Fun.constFalse, Predicate.nand(Fun.constFalse))(null))
  })
})

describe("every", () => {
  it("returns true when all predicates pass", () => {
    const predicate = Predicate.every([isPositive, isLessThan2])

    Assert.isTrue(predicate(1))
    Assert.isFalse(predicate(0))
    Assert.isFalse(predicate(-2))
  })

  it("returns true for empty collections", () => {
    const predicate = Predicate.every([])

    Assert.isTrue(predicate(0))
  })
})

describe("some", () => {
  it("returns true when any predicate passes", () => {
    const predicate = Predicate.some([isPositive, isNegative])

    Assert.isFalse(predicate(0))
    Assert.isTrue(predicate(-1))
    Assert.isTrue(predicate(1))
  })

  it("returns false for empty collections", () => {
    const predicate = Predicate.some([])

    Assert.isFalse(predicate(0))
  })
})

describe("isTruthy", () => {
  it("uses JavaScript truthiness", () => {
    Assert.isTrue(Predicate.isTruthy(true))
    Assert.isFalse(Predicate.isTruthy(false))
    Assert.isTrue(Predicate.isTruthy("a"))
    Assert.isFalse(Predicate.isTruthy(""))
    Assert.isTrue(Predicate.isTruthy(1))
    Assert.isFalse(Predicate.isTruthy(0))
    Assert.isTrue(Predicate.isTruthy(1n))
    Assert.isFalse(Predicate.isTruthy(0n))
  })
})

describe("isSet", () => {
  it("detects Set instances", () => {
    Assert.isTrue(Predicate.isSet(new Set([1, 2])))
    Assert.isTrue(Predicate.isSet(new Set()))
    Assert.isFalse(Predicate.isSet({}))
    Assert.isFalse(Predicate.isSet(null))
    Assert.isFalse(Predicate.isSet(undefined))
  })
})

describe("isMap", () => {
  it("detects Map instances", () => {
    Assert.isTrue(Predicate.isMap(new Map()))
    Assert.isFalse(Predicate.isMap({}))
    Assert.isFalse(Predicate.isMap(null))
    Assert.isFalse(Predicate.isMap(undefined))
  })
})

describe("isString", () => {
  it("detects string values", () => {
    Assert.isTrue(Predicate.isString("a"))
    Assert.isFalse(Predicate.isString(1))
    Assert.isFalse(Predicate.isString(new String("a")))
  })
})

describe("isNumber", () => {
  it("detects number values", () => {
    Assert.isTrue(Predicate.isNumber(2))
    Assert.isTrue(Predicate.isNumber(Number.NaN))
    Assert.isFalse(Predicate.isNumber("2"))
  })
})

describe("isBoolean", () => {
  it("detects boolean values", () => {
    Assert.isTrue(Predicate.isBoolean(true))
    Assert.isTrue(Predicate.isBoolean(false))
    Assert.isFalse(Predicate.isBoolean("true"))
  })
})

describe("isBigInt", () => {
  it("detects bigint values", () => {
    Assert.isTrue(Predicate.isBigInt(1n))
    Assert.isFalse(Predicate.isBigInt(1))
  })
})

describe("isSymbol", () => {
  it("detects symbol values", () => {
    Assert.isTrue(Predicate.isSymbol(Symbol.for("a")))
    Assert.isFalse(Predicate.isSymbol("a"))
  })
})

describe("isPropertyKey", () => {
  it("accepts strings, numbers, and symbols", () => {
    Assert.isTrue(Predicate.isPropertyKey("a"))
    Assert.isTrue(Predicate.isPropertyKey(1))
    Assert.isTrue(Predicate.isPropertyKey(Number.NaN))
    Assert.isTrue(Predicate.isPropertyKey(Symbol.for("a")))
    Assert.isFalse(Predicate.isPropertyKey(true))
  })
})

describe("isFunction", () => {
  it("detects callable values", () => {
    Assert.isTrue(Predicate.isFunction(Predicate.isFunction))
    Assert.isFalse(Predicate.isFunction("function"))
  })
})

describe("isUndefined", () => {
  it("detects undefined", () => {
    Assert.isTrue(Predicate.isUndefined(undefined))
    Assert.isFalse(Predicate.isUndefined(null))
    Assert.isFalse(Predicate.isUndefined("undefined"))
  })
})

describe("isNotUndefined", () => {
  it("filters out undefined", () => {
    Assert.isFalse(Predicate.isNotUndefined(undefined))
    Assert.isTrue(Predicate.isNotUndefined(null))
    Assert.isTrue(Predicate.isNotUndefined("undefined"))
  })
})

describe("isNull", () => {
  it("detects null", () => {
    Assert.isTrue(Predicate.isNull(null))
    Assert.isFalse(Predicate.isNull(undefined))
    Assert.isFalse(Predicate.isNull("null"))
  })
})

describe("isNotNull", () => {
  it("filters out null", () => {
    Assert.isFalse(Predicate.isNotNull(null))
    Assert.isTrue(Predicate.isNotNull(undefined))
    Assert.isTrue(Predicate.isNotNull("null"))
  })
})

describe("isNullish", () => {
  it("detects null and undefined", () => {
    Assert.isTrue(Predicate.isNullish(null))
    Assert.isTrue(Predicate.isNullish(undefined))
    Assert.isFalse(Predicate.isNullish({}))
    Assert.isFalse(Predicate.isNullish([]))
  })
})

describe("isNotNullish", () => {
  it("filters out null and undefined", () => {
    Assert.isTrue(Predicate.isNotNullish({}))
    Assert.isTrue(Predicate.isNotNullish([]))
    Assert.isFalse(Predicate.isNotNullish(null))
    Assert.isFalse(Predicate.isNotNullish(undefined))
  })
})

describe("isNever", () => {
  it("always returns false", () => {
    Assert.isFalse(Predicate.isNever(null))
    Assert.isFalse(Predicate.isNever(undefined))
    Assert.isFalse(Predicate.isNever({}))
    Assert.isFalse(Predicate.isNever([]))
  })
})

describe("isUnknown", () => {
  it("always returns true", () => {
    Assert.isTrue(Predicate.isUnknown(null))
    Assert.isTrue(Predicate.isUnknown(undefined))
    Assert.isTrue(Predicate.isUnknown({}))
    Assert.isTrue(Predicate.isUnknown([]))
  })
})

describe("isObjectOrArray", () => {
  it("accepts objects and arrays but not null", () => {
    Assert.isTrue(Predicate.isObjectOrArray({}))
    Assert.isTrue(Predicate.isObjectOrArray([]))
    Assert.isFalse(Predicate.isObjectOrArray(null))
    Assert.isFalse(Predicate.isObjectOrArray(() => {}))
  })
})

describe("isObject", () => {
  it("accepts objects but not arrays or functions", () => {
    Assert.isTrue(Predicate.isObject({}))
    Assert.isTrue(Predicate.isObject({ a: 1 }))
    Assert.isFalse(Predicate.isObject([]))
    Assert.isFalse(Predicate.isObject([1, 2, 3]))
    Assert.isFalse(Predicate.isObject(null))
    Assert.isFalse(Predicate.isObject(undefined))
    Assert.isFalse(Predicate.isObject(() => null))
  })
})

describe("isReadonlyObject", () => {
  it("behaves like isObject", () => {
    Assert.isTrue(Predicate.isReadonlyObject({}))
    Assert.isTrue(Predicate.isReadonlyObject({ a: 1 }))
    Assert.isFalse(Predicate.isReadonlyObject([]))
    Assert.isFalse(Predicate.isReadonlyObject([1, 2, 3]))
    Assert.isFalse(Predicate.isReadonlyObject(null))
    Assert.isFalse(Predicate.isReadonlyObject(undefined))
  })
})

describe("isObjectKeyword", () => {
  it("accepts objects, arrays, and functions", () => {
    Assert.isTrue(Predicate.isObjectKeyword({}))
    Assert.isTrue(Predicate.isObjectKeyword([]))
    Assert.isTrue(Predicate.isObjectKeyword(() => 1))
    Assert.isFalse(Predicate.isObjectKeyword(null))
    Assert.isFalse(Predicate.isObjectKeyword(undefined))
    Assert.isFalse(Predicate.isObjectKeyword("a"))
    Assert.isFalse(Predicate.isObjectKeyword(1))
    Assert.isFalse(Predicate.isObjectKeyword(true))
    Assert.isFalse(Predicate.isObjectKeyword(1n))
    Assert.isFalse(Predicate.isObjectKeyword(Symbol.for("a")))
  })
})

describe("hasProperty", () => {
  it("detects properties with string and symbol keys", () => {
    const a = Symbol.for("effect/test/a")

    Assert.isTrue(Predicate.hasProperty({ a: 1 }, "a"))
    Assert.isTrue(Predicate.hasProperty("a")({ a: 1 }))
    Assert.isTrue(Predicate.hasProperty({ [a]: 1 }, a))
    Assert.isTrue(Predicate.hasProperty(a)({ [a]: 1 }))
  })

  it("returns false when the key is missing or the value is not object-like", () => {
    const a = Symbol.for("effect/test/a")

    Assert.isFalse(Predicate.hasProperty({}, "a"))
    Assert.isFalse(Predicate.hasProperty(null, "a"))
    Assert.isFalse(Predicate.hasProperty(undefined, "a"))
    Assert.isFalse(Predicate.hasProperty(() => {}, "a"))

    Assert.isFalse(Predicate.hasProperty({}, a))
    Assert.isFalse(Predicate.hasProperty(null, a))
    Assert.isFalse(Predicate.hasProperty(undefined, a))
    Assert.isFalse(Predicate.hasProperty(() => {}, a))
  })
})

describe("isTagged", () => {
  it("matches objects with the expected _tag", () => {
    Assert.isFalse(Predicate.isTagged(1, "a"))
    Assert.isFalse(Predicate.isTagged("", "a"))
    Assert.isFalse(Predicate.isTagged({}, "a"))
    Assert.isFalse(Predicate.isTagged("a")({}))
    Assert.isFalse(Predicate.isTagged({ a: "a" }, "a"))
    Assert.isTrue(Predicate.isTagged({ _tag: "a" }, "a"))
    Assert.isTrue(Predicate.isTagged("a")({ _tag: "a" }))
  })
})

describe("isError", () => {
  it("detects Error instances", () => {
    Assert.isTrue(Predicate.isError(new Error()))
    Assert.isFalse(Predicate.isError(null))
    Assert.isFalse(Predicate.isError({}))
  })
})

describe("isUint8Array", () => {
  it("detects Uint8Array instances", () => {
    Assert.isTrue(Predicate.isUint8Array(new Uint8Array()))
    Assert.isFalse(Predicate.isUint8Array(null))
    Assert.isFalse(Predicate.isUint8Array({}))
  })
})

describe("isDate", () => {
  it("detects Date instances", () => {
    Assert.isTrue(Predicate.isDate(new Date()))
    Assert.isFalse(Predicate.isDate(null))
    Assert.isFalse(Predicate.isDate({}))
  })
})

describe("isIterable", () => {
  it("detects iterable values including strings", () => {
    Assert.isTrue(Predicate.isIterable([]))
    Assert.isTrue(Predicate.isIterable(""))
    Assert.isTrue(Predicate.isIterable(new Set()))
    Assert.isTrue(Predicate.isIterable(new Map()))

    Assert.isFalse(Predicate.isIterable(null))
    Assert.isFalse(Predicate.isIterable({}))
  })
})

describe("isIterator", () => {
  it("detects iterator values with a callable next method", () => {
    function* gen() {
      yield 1
    }
    Assert.isTrue(Predicate.isIterator([1, 2][Symbol.iterator]()))
    Assert.isTrue(Predicate.isIterator(gen()))
    Assert.isTrue(Predicate.isIterator({ next: () => ({ value: 1, done: false }) }))

    Assert.isFalse(Predicate.isIterator([]))
    Assert.isFalse(Predicate.isIterator(""))
    Assert.isFalse(Predicate.isIterator({ next: 1 }))
    Assert.isFalse(Predicate.isIterator(null))
    Assert.isFalse(Predicate.isIterator({}))
  })
})

describe("isPromise", () => {
  it("detects promise-like values with then and catch", () => {
    Assert.isTrue(Predicate.isPromise(Promise.resolve("ok")))
    /* oxlint-disable-next-line no-thenable */
    Assert.isTrue(Predicate.isPromise({ then: () => {}, catch: () => {} }))
    /* oxlint-disable-next-line no-thenable */
    Assert.isFalse(Predicate.isPromise({ then: () => {} }))
    Assert.isFalse(Predicate.isPromise({}))
  })
})

describe("isPromiseLike", () => {
  it("detects thenables", () => {
    Assert.isTrue(Predicate.isPromiseLike(Promise.resolve("ok")))
    /* oxlint-disable-next-line no-thenable */
    Assert.isTrue(Predicate.isPromiseLike({ then: () => {} }))
    Assert.isFalse(Predicate.isPromiseLike({}))
    Assert.isFalse(Predicate.isPromiseLike(null))
  })
})

describe("isRegExp", () => {
  it("detects RegExp instances", () => {
    Assert.isTrue(Predicate.isRegExp(/a/))
    Assert.isFalse(Predicate.isRegExp(null))
    Assert.isFalse(Predicate.isRegExp("a"))
  })
})

describe("isTupleOf", () => {
  it("checks for exact length", () => {
    Assert.isTrue(Predicate.isTupleOf([1, 2, 3], 3))
    Assert.isFalse(Predicate.isTupleOf([1, 2, 3], 4))
    Assert.isFalse(Predicate.isTupleOf([1, 2, 3], 2))
  })

  it("supports curried usage", () => {
    const isPair = Predicate.isTupleOf(2)

    Assert.isTrue(isPair(["a", "b"]))
    Assert.isFalse(isPair(["a"]))
  })
})

describe("isTupleOfAtLeast", () => {
  it("checks for minimum length", () => {
    Assert.isTrue(Predicate.isTupleOfAtLeast([1, 2, 3], 3))
    Assert.isTrue(Predicate.isTupleOfAtLeast([1, 2, 3], 2))
    Assert.isFalse(Predicate.isTupleOfAtLeast([1, 2, 3], 4))
  })

  it("supports curried usage", () => {
    const hasAtLeast2 = Predicate.isTupleOfAtLeast(2)

    Assert.isTrue(hasAtLeast2(["a", "b", "c"]))
    Assert.isFalse(hasAtLeast2(["a"]))
  })
})
