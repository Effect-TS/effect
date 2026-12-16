import { Cause, Duration, Equivalence, type Exit, Option, Order, Predicate, type Result, type Schema } from "effect"
import { Assert } from "effect/testing"
import { describe, expect, it } from "tstyche"

class CustomError extends Error {
  readonly code = 404
}

type Event =
  | { readonly _tag: "Created"; readonly id: number }
  | { readonly _tag: "Deleted"; readonly id: number }

describe("Assert types", () => {
  it("narrows booleans, nullability, guards, types, properties, tags, and control flow", () => {
    const opt = Option.some(1) as Option.Option<number>
    Assert.isTrue(Option.isSome(opt))
    expect(opt).type.toBe<Option.Some<number>>()

    const uTrue: unknown = true
    Assert.isTrue(uTrue)
    expect(uTrue).type.toBe<true>()

    const uFalse: unknown = false
    Assert.isFalse(uFalse)
    expect(uFalse).type.toBe<false>()

    const maybe = "hi" as string | null | undefined
    Assert.ok(maybe)
    expect(maybe).type.toBe<string>()

    const num = 1 as number | null | undefined
    Assert.defined(num)
    expect(num).type.toBe<number | null>()
    Assert.notNull(num)
    expect(num).type.toBe<number>()

    const nullable = "x" as string | null | undefined
    Assert.notNullish(nullable)
    expect(nullable).type.toBe<string>()
    expect(Assert.present("x" as string | null | undefined)).type.toBe<string>()

    const uNullish: unknown = null
    Assert.nullish(uNullish)
    expect(uNullish).type.toBe<null | undefined>()

    const uRef: unknown = "ok"
    Assert.satisfies(uRef, Predicate.isString)
    expect(uRef).type.toBe<string>()
    const uPred: unknown = 1
    const checkPred: Predicate.Predicate<unknown> = (x) => x === 1
    Assert.satisfies(uPred, checkPred)
    expect(uPred).type.toBe<unknown>()

    const uNan: unknown = Number.NaN
    Assert.isNaN(uNan)
    expect(uNan).type.toBe<number>()

    const uArr = [1] as Array<number> | undefined
    Assert.isArray(uArr)
    expect(uArr).type.toBe<Array<number>>()

    const uObj = {} as { readonly a: 1 } | ReadonlyArray<number> | string
    Assert.isObject(uObj)
    expect(uObj).type.toBe<{ readonly a: 1 }>()

    const uErr: unknown = new CustomError("e")
    Assert.instanceOf(uErr, CustomError)
    expect(uErr).type.toBe<CustomError>()

    const unionProp: unknown = {}
    Assert.hasProperty(unionProp, "a" as "a" | "b")
    expect(unionProp).type.toBe<{ readonly a: unknown } | { readonly b: unknown }>()

    const decoded: unknown = {}
    Assert.hasProperty(decoded, "timeout")
    Assert.propertyEquals(decoded, "retries", 3)
    expect(decoded).type.toBe<{ readonly timeout: unknown }>()

    const event = undefined as Event | undefined
    Assert.hasTag(event, "Created")
    expect(event).type.toBe<{ readonly _tag: "Created"; readonly id: number }>()
    expect(Assert.hasTag).type.not.toBeCallableWith(event, "Missing")

    const notNarrowed = { _tag: "Created", id: 1 } as Event
    Assert.notHasTag(notNarrowed, "Created")
    expect(notNarrowed).type.toBe<Event>()

    // strictEquals does not narrow
    const lit = "a" as "a" | "b"
    Assert.strictEquals(lit, "a")
    expect(lit).type.toBe<"a" | "b">()

    expect(Assert.fail("nope")).type.toBe<never>()
    expect(Assert.unreachable).type.not.toBeCallableWith("reachable")
  })

  it("narrows Option, Result, and Exit and enforces container payload types", () => {
    const check = (
      opt: Option.Option<number> | undefined,
      res: Result.Result<number, string>,
      exit: Exit.Exit<number, string>
    ) => {
      Assert.some(opt, 1)
      expect(opt).type.toBe<Option.Some<number>>()
      Assert.success(res, 1)
      expect(res).type.toBe<Result.Success<number, string>>()
      Assert.exitFail(exit, "boom")
      expect(exit).type.toBe<Exit.Failure<number, string>>()
    }
    expect(check).type.not.toBe<never>()

    const res = undefined as unknown as Result.Result<number, string>
    const exit = undefined as unknown as Exit.Exit<number, string>
    expect(Assert.isSuccess).type.not.toBeCallableWith(exit)
    expect(Assert.isExitSuccess).type.not.toBeCallableWith(res)
    expect(Assert.some).type.not.toBeCallableWith(Option.some(1), "one")
    expect(Assert.failure).type.not.toBeCallableWith(res, 1)
    expect(Assert.exitFailure).type.not.toBeCallableWith(exit, Cause.fail(1))
    expect(Assert.exitFailure).type.toBeCallableWith(exit, Cause.die("defect"))
    expect(Assert.causeFail).type.not.toBeCallableWith(Cause.fail("boom"), 1)
    expect(Assert.hasFails).type.not.toBeCallableWith(Option.none())
  })

  it("checks equality, ordering, collections, exceptions, and helper types", () => {
    expect(Assert.equals).type.toBeCallableWith(["a"] as Array<string>, ["a"] as ReadonlyArray<string>)
    expect(Assert.equals).type.not.toBeCallableWith(123, "abc")
    expect(Assert.strictEquals).type.not.toBeCallableWith(1, "1")
    expect(Assert.sameHash).type.not.toBeCallableWith(1, "1")

    const tree = undefined as unknown as Schema.StringTree
    expect(Assert.equals).type.toBeCallableWith(tree, { a: "x", b: ["y", undefined] })

    const byId = Equivalence.mapInput(Equivalence.strictEqual<number>(), (p: { readonly id: number }) => p.id)
    expect(Assert.equals).type.toBeCallableWith({ id: 1, name: "a" }, { id: 1, name: "b" }, { equivalence: byId })
    expect(Assert.equals).type.not.toBeCallableWith("a", "b", { equivalence: byId })

    expect(Assert.greaterThan).type.toBeCallableWith(2, 1, "label")
    expect(Assert.greaterThan).type.not.toBeCallableWith("a", "b")
    expect(Assert.greaterThan).type.toBeCallableWith(Duration.seconds(2), Duration.seconds(1), {
      order: Duration.Order
    })
    expect(Assert.between).type.toBeCallableWith(2, 1, 3, "label")
    expect(Assert.between).type.not.toBeCallableWith("a", "b", "c")
    expect(Assert.sorted).type.toBeCallableWith([1, 2], "label")
    expect(Assert.sorted).type.not.toBeCallableWith(["a", "b"])
    expect(Assert.sorted).type.toBeCallableWith(["a", "b"], { order: Order.String, strict: true })

    expect(Assert.contains).type.not.toBeCallableWith("hello", "ell")
    expect(Assert.containsAll).type.not.toBeCallableWith(["a"], "a")
    expect(Assert.contains).type.toBeCallableWith(new Map([["a", 1]]), ["a", 1] as const)
    expect(Assert.sameMembers).type.not.toBeCallableWith([1], ["1"])

    expect(Assert.throws(() => 1)).type.toBe<unknown>()
    expect(Assert.throws(() => 1, CustomError)).type.toBe<CustomError>()
    expect(Assert.doesNotThrow(() => 1)).type.toBe<number>()
    expect(Assert.match("a", /a/)).type.toBe<RegExpExecArray>()

    function checkNumber(value: unknown): asserts value is number {
      Assert.isNumber(value)
    }
    const wrapped: typeof checkNumber = Assert.helper(checkNumber)
    const value = 1 as number | string
    wrapped(value)
    expect(value).type.toBe<number>()
  })
})
