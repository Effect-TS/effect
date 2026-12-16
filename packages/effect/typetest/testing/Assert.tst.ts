import { Cause, Data, Duration, Equivalence, Exit, Option, Order, Predicate, type Result, type Schema } from "effect"
import { Assert } from "effect/testing"
import { describe, expect, it } from "tstyche"

class CustomError extends Error {
  readonly code = 404
}

class OtherError extends Error {
  readonly other = true
}

type Event =
  | { readonly _tag: "Created"; readonly id: number; readonly name: string }
  | { readonly _tag: "Deleted"; readonly id: number; readonly reason?: string | undefined }

class Person extends Data.Class<{ readonly id: number; readonly name: string }> {}

describe("Assert narrowings", () => {
  it("satisfies narrows only for refinements", () => {
    const value: unknown = "hello"
    Assert.satisfies(value, Predicate.isString)
    expect(value).type.toBe<string>()
    const input: unknown = 1
    const check: Predicate.Predicate<unknown> = (n) => n === 1
    Assert.satisfies(input, check)
    expect(input).type.toBe<unknown>()
    expect(Assert.satisfies).type.not.toBeCallableWith("one", (n: number) => n > 0)
  })

  it("narrows booleans, truthiness, nullability, and instances", () => {
    const yes: unknown = true
    Assert.isTrue(yes)
    expect(yes).type.toBe<true>()
    const no: unknown = false
    Assert.isFalse(no)
    expect(no).type.toBe<false>()

    const b = true as boolean
    Assert.isTrue(b)
    expect(b).type.toBe<true>()

    const f = false as boolean
    Assert.isFalse(f)
    expect(f).type.toBe<false>()

    // isTrue narrows through its condition, as an `if` does
    const option = Option.some(1) as Option.Option<number>
    Assert.isTrue(Option.isSome(option))
    expect(option).type.toBe<Option.Some<number>>()
    const flag = true as boolean | undefined
    Assert.isTrue(flag)
    expect(flag).type.toBe<true>()
    const off = false as boolean | null
    Assert.isFalse(off)
    expect(off).type.toBe<false>()

    // present returns the value, without null and undefined
    expect(Assert.present("x" as string | null | undefined)).type.toBe<string>()
    expect(Assert.present(new Map<string, number>().get("a"))).type.toBe<number>()

    const maybeStr = "hi" as string | null | undefined
    Assert.ok(maybeStr)
    expect(maybeStr).type.toBe<string>()

    const maybeNum = 1 as number | null | undefined
    Assert.defined(maybeNum)
    expect(maybeNum).type.toBe<number | null>()
    Assert.notNull(maybeNum)
    expect(maybeNum).type.toBe<number>()

    const nullable = "x" as string | null | undefined
    Assert.notNullish(nullable)
    expect(nullable).type.toBe<string>()

    const u1: unknown = undefined
    Assert.isUndefined(u1)
    expect(u1).type.toBe<undefined>()

    const u2: unknown = null
    Assert.isNull(u2)
    expect(u2).type.toBe<null>()

    const u3: unknown = null
    Assert.nullish(u3)
    expect(u3).type.toBe<null | undefined>()

    const u4: unknown = new CustomError("boom")
    Assert.instanceOf(u4, CustomError)
    expect(u4).type.toBe<CustomError>()

    const either = new CustomError("boom") as CustomError | OtherError
    Assert.notInstanceOf(either, OtherError)
    expect(either).type.toBe<CustomError | OtherError>()

    class First {
      value = 1
    }
    class Second {
      value = 2
    }
    const sameShape = new First() as First | Second
    Assert.notInstanceOf(sameShape, Second)
    expect(sameShape).type.toBe<First | Second>()
  })

  it("narrows tagged values of any sum type by _tag", () => {
    const option = Option.some(1) as Option.Option<number>
    Assert.hasTag(option, "Some")
    expect(option).type.toBe<Option.Some<number>>()

    const exit = Exit.succeed(1) as Exit.Exit<number, string>
    Assert.hasTag(exit, "Failure")
    expect(exit).type.toBe<Exit.Failure<number, string>>()

    const checkResult = (result: Result.Result<number, string>) => {
      Assert.hasTag(result, "Success")
      expect(result).type.toBe<Result.Success<number, string>>()
    }
    expect(checkResult).type.not.toBe<never>()

    const event = { _tag: "Created", id: 1, name: "a" } as Event
    Assert.hasTag(event, "Created")
    expect(event).type.toBe<{ readonly _tag: "Created"; readonly id: number; readonly name: string }>()

    const widened = { _tag: "x", n: 1 } as { readonly _tag: string; readonly n: number }
    Assert.hasTag(widened, "x")
    expect(widened).type.toBe<{ readonly _tag: string; readonly n: number } & { readonly _tag: "x" }>()

    expect(Assert.hasTag).type.not.toBeCallableWith(event, "Missing")
    expect(Assert.hasTag).type.not.toBeCallableWith({ id: 1 }, "Created")
  })

  it("narrows properties and identity", () => {
    const obj = { a: 1 } as { readonly a?: number | undefined; readonly b?: string }
    Assert.hasProperty(obj, "a")
    expect(obj.a).type.toBe<number | undefined>()
    Assert.defined(obj.a)
    expect(obj.a).type.toBe<number>()

    const union: unknown = {}
    Assert.hasProperty(union, "a" as "a" | "b")
    expect(union).type.toBe<{ readonly a: unknown } | { readonly b: unknown }>()

    const unknownObj = {} as object
    Assert.hasProperty(unknownObj, "key")
    expect(unknownObj.key).type.toBe<unknown>()

    const decoded: unknown = {}
    Assert.hasProperty(decoded, "timeout")
    expect(decoded.timeout).type.toBe<unknown>()
    Assert.propertyEquals(decoded, "retries", 3)
    expect(decoded).type.toBe<{ readonly timeout: unknown }>()
    const json = {} as Schema.Json
    expect(Assert.propertyEquals).type.toBeCallableWith(json, "timeout", "5 seconds")
    expect(Assert.propertyEquals).type.toBeCallableWith(undefined as unknown, "timeout", 5)
    expect(Assert.hasProperty).type.toBeCallableWith(json, "timeout", "label")
    expect(Assert.hasProperty).type.not.toBeCallableWith(json, "timeout", 5)

    const optional = { a: 1 } as { readonly a?: number | undefined; readonly b?: string }
    expect(Assert.propertyEquals).type.toBeCallableWith(optional, "a", 1)
    expect(Assert.propertyEquals).type.toBeCallableWith(optional, "a", undefined, "label")

    // strictEquals compares, it does not narrow
    const literal = "a" as "a" | "b"
    Assert.strictEquals(literal, "a")
    expect(literal).type.toBe<"a" | "b">()
    let counter = 0 as number
    Assert.strictEquals(counter, 0)
    counter++
    expect(Assert.strictEquals).type.toBeCallableWith(counter, 1)
  })

  it("leaves property comparisons and negative tag checks to runtime", () => {
    const event = { _tag: "Created", id: 1, name: "a" } as Event
    Assert.propertyEquals(event, "_tag", "Created")
    expect(event).type.toBe<Event>()
    Assert.notHasTag(event, "Created")
    expect(event).type.toBe<Event>()
    expect(Assert.notHasTag).type.not.toBeCallableWith(event, "Missing")
  })

  it("narrows control flow via fail and unreachable returning never", () => {
    const check = (value: "a" | "b"): number => {
      switch (value) {
        case "a":
          return 1
        case "b":
          return 2
        default:
          return Assert.unreachable(value)
      }
    }
    expect(check).type.toBe<(value: "a" | "b") => number>()
    expect(Assert.fail("nope")).type.toBe<never>()
    expect(Assert.unreachable).type.not.toBeCallableWith("reachable")
  })
})

describe("Assert traits", () => {
  it("equals infers a shared type or accepts an explicit type and Equivalence", () => {
    expect(Assert.equals).type.toBeCallableWith(1, 2)
    expect(Assert.equals).type.toBeCallableWith(1 as number | undefined, undefined)
    expect(Assert.equals).type.toBeCallableWith(Option.some(1), Option.none())
    expect(Assert.equals).type.toBeCallableWith({ id: 1, name: "Ada" }, { id: 1, name: "Ada" }, "label")
    expect(Assert.equals).type.toBeCallableWith(new Person({ id: 1, name: "Ada" }), new Person({ id: 1, name: "Ada" }))
    expect(Assert.equals).type.not.toBeCallableWith(123, "abc")
    // Inference can form a union of object shapes. An explicit type fixes the shape.
    expect(Assert.equals).type.toBeCallableWith({ id: 1 }, { id: "1" })
    expect(Assert.equals<{ id: number; name: string }>).type.not.toBeCallableWith(
      { id: 1, name: "Ada" },
      { id: 1, nam: "Ada" }
    )
    expect(Assert.equals<Option.Option<number | string>>).type.toBeCallableWith(Option.some(1), Option.some("a"))
    expect(Assert.equals).type.not.toBeCallableWith(
      Option.some(1) as Option.Some<number>,
      Option.some("a") as Option.Some<string>
    )

    // The expected value may be a read-only view of the actual one
    const ids: ReadonlyArray<string> = ["a"]
    const rows = [{ id: "a", tags: ["x"] }] as const
    expect(Assert.equals).type.toBeCallableWith(["a"] as Array<string>, ids)
    expect(Assert.equals<ReadonlyArray<{ id: string; tags: ReadonlyArray<string> }>>).type.toBeCallableWith(
      [{ id: "a", tags: ["x"] }] as Array<{ id: string; tags: Array<string> }>,
      rows
    )
    expect(Assert.equals).type.toBeCallableWith(
      new Map<string, Array<number>>(),
      new Map<string, ReadonlyArray<number>>() as ReadonlyMap<string, ReadonlyArray<number>>
    )
    expect(Assert.notEquals).type.toBeCallableWith(["a"] as Array<string>, ids)
    expect(Assert.equals).type.not.toBeCallableWith(["a"] as Array<string>, [1] as ReadonlyArray<number>)
    expect(Assert.notEquals).type.not.toBeCallableWith(123, "abc")
    expect(Assert.sameHash).type.not.toBeCallableWith(123, "abc")

    // Wider, narrower and branded values on either side
    const nonEmpty = [1] as unknown as readonly [number, ...Array<number>]
    expect(Assert.equals).type.toBeCallableWith(nonEmpty, [1, 2])
    expect(Assert.equals<Array<Option.Option<number>>>).type.toBeCallableWith(
      [Option.some(1)] as Array<Option.Some<number>>,
      [Option.none()]
    )
    expect(Assert.equals).type.toBeCallableWith(
      new Uint8Array() as Uint8Array<ArrayBuffer>,
      new Uint8Array() as Uint8Array<ArrayBufferLike>
    )
    expect(Assert.strictEquals).type.toBeCallableWith(1 as number, 1 as number | undefined)
    expect(Assert.strictEquals<"a" | "b">).type.not.toBeCallableWith("a", "c")
    expect(Assert.notStrictEquals).type.not.toBeCallableWith(1, "1")

    expect(Assert.equals<ReadonlyArray<number>>).type.toBeCallableWith([1], [1])

    // Recursive types, and generic ones
    const tree = undefined as unknown as Schema.StringTree
    expect(Assert.equals).type.toBeCallableWith(tree, { a: "x", b: ["y", undefined] })
    const generic = <T>(actual: T, expected: T, wider: unknown, items: Array<T>, view: ReadonlyArray<T>) => {
      Assert.equals(actual, expected)
      Assert.equals(actual, wider)
      Assert.equals(items, view)
      Assert.equals(view, items)
      Assert.strictEquals(actual, expected)
      Assert.sameHash(actual, expected)
    }
    expect(generic).type.not.toBe<never>()

    const byId = Equivalence.mapInput(Equivalence.strictEqual<number>(), (p: { readonly id: number }) => p.id)
    expect(Assert.equals).type.toBeCallableWith({ id: 1, name: "Ada" }, { id: 1, name: "Grace" }, {
      equivalence: byId
    })
    expect(Assert.equals).type.not.toBeCallableWith("a", "b", { equivalence: byId })
  })

  it("orders numbers by default and other values by a supplied Order", () => {
    expect(Assert.greaterThan).type.toBeCallableWith(2, 1)
    expect(Assert.greaterThan).type.toBeCallableWith(2, 1, { message: "numeric" })
    expect(Assert.greaterThan).type.toBeCallableWith(2 as 1 | 2, 5, "label")
    expect(Assert.lessThan).type.not.toBeCallableWith("a", "b")
    expect(Assert.greaterThanOrEqualTo).type.not.toBeCallableWith(1n, 2n)
    expect(Assert.lessThanOrEqualTo).type.not.toBeCallableWith(new Date(0), new Date(1))
    expect(Assert.greaterThanOrEqualTo).type.toBeCallableWith(1n, 2n, { order: Order.BigInt })
    expect(Assert.lessThanOrEqualTo).type.toBeCallableWith(new Date(0), new Date(1), { order: Order.Date })
    expect(Assert.between).type.toBeCallableWith(2, 1, 3, { message: "count" })
    expect(Assert.between).type.not.toBeCallableWith(2, 1, 3, { exclusiveMaximum: true })
    expect(Assert.between).type.not.toBeCallableWith("a", "b", "c")
    const strings = { order: Order.String, message: "label" }
    expect(Assert.sorted).type.not.toBeCallableWith([1, 2], strings)
    expect(Assert.between).type.not.toBeCallableWith(2, 1, 3, strings)
    expect(Assert.sorted).type.not.toBeCallableWith(["a", "b"])
    expect(Assert.sorted).type.not.toBeCallableWith([1, 2], { reverse: true })
    expect(Assert.sorted).type.toBeCallableWith([2, 1], { order: Order.flip(Order.Number), strict: true })
    expect(Assert.sorted).type.toBeCallableWith([1, 2, 3], { strict: true })
    expect(Assert.greaterThan).type.not.toBeCallableWith(1, "a")
    expect(Assert.greaterThan).type.not.toBeCallableWith({ a: 1 }, { a: 2 })
    expect(Assert.greaterThan).type.not.toBeCallableWith(Duration.seconds(2), Duration.seconds(1))
    expect(Assert.between).type.not.toBeCallableWith(Duration.seconds(2), Duration.seconds(1), Duration.seconds(3))
    expect(Assert.sorted).type.not.toBeCallableWith([{ a: 1 }])

    expect(Assert.greaterThan).type.toBeCallableWith(Duration.seconds(2), Duration.seconds(1), {
      order: Duration.Order
    })
    expect(Assert.between).type.toBeCallableWith(Duration.seconds(2), Duration.seconds(1), Duration.seconds(3), {
      order: Duration.Order
    })
    expect(Assert.sorted).type.toBeCallableWith([{ a: 1 }], {
      order: Order.mapInput(Order.Number, (v: { readonly a: number }) => v.a)
    })
    expect(Assert.greaterThan).type.not.toBeCallableWith(Duration.seconds(2), Duration.seconds(1), {
      order: Order.Number
    })
    expect(Assert.closeTo).type.toBeCallableWith(1, 2, 0.1)
    expect(Assert.closeTo).type.not.toBeCallableWith(1, 2, { absolute: 1 })
    expect(Assert.closeTo).type.not.toBeCallableWith(1, 2, { relative: 1 })
    expect(Assert.closeTo).type.not.toBeCallableWith(Duration.seconds(1), Duration.seconds(1))
  })
})

describe("Assert containers", () => {
  it("narrows Option, Result and Exit to the asserted variant", () => {
    const option = Option.some(1) as Option.Option<number>
    Assert.isSome(option)
    expect(option).type.toBe<Option.Some<number>>()

    const absent = Option.none() as Option.Option<number>
    Assert.isNone(absent)
    expect(absent).type.toBe<Option.None<number>>()

    const withValue = Option.some(1) as Option.Option<number>
    Assert.some(withValue, 1)
    expect(withValue).type.toBe<Option.Some<number>>()

    const checkResult = (ok: Result.Result<number, string>, failed: Result.Result<number, string>) => {
      Assert.isSuccess(ok)
      expect(ok).type.toBe<Result.Success<number, string>>()
      Assert.isFailure(failed)
      expect(failed).type.toBe<Result.Failure<number, string>>()
    }
    expect(checkResult).type.not.toBe<never>()
    const checkResultValues = (ok: Result.Result<number, string>, failed: Result.Result<number, string>) => {
      Assert.success(ok, 1)
      expect(ok).type.toBe<Result.Success<number, string>>()
      Assert.failure(failed, "boom")
      expect(failed).type.toBe<Result.Failure<number, string>>()
    }
    expect(checkResultValues).type.not.toBe<never>()

    const checkExit = (ok: Exit.Exit<number, string>, failed: Exit.Exit<number, string>) => {
      Assert.isExitSuccess(ok)
      expect(ok).type.toBe<Exit.Success<number, string>>()
      Assert.isExitFailure(failed)
      expect(failed).type.toBe<Exit.Failure<number, string>>()
    }
    expect(checkExit).type.not.toBe<never>()
    const checkExitValues = (ok: Exit.Exit<number, string>, failed: Exit.Exit<number, string>) => {
      Assert.exitSuccess(ok, 1)
      expect(ok).type.toBe<Exit.Success<number, string>>()
      Assert.exitFailure(failed, Cause.fail("boom"))
      expect(failed).type.toBe<Exit.Failure<number, string>>()
    }
    expect(checkExitValues).type.not.toBe<never>()

    // A container from a lookup, or undefined
    const found = Option.some(1) as Option.Option<number> | undefined
    Assert.isSome(found)
    expect(found).type.toBe<Option.Some<number>>()
    const maybeExit = undefined as Exit.Exit<number, string> | undefined
    Assert.isExitFailure(maybeExit)
    expect(maybeExit).type.toBe<Exit.Failure<number, string>>()
    const event = undefined as Event | undefined
    Assert.hasTag(event, "Created")
    expect(event).type.toBe<{ readonly _tag: "Created"; readonly id: number; readonly name: string }>()
  })

  it("narrows exact failed exits and checks typed errors", () => {
    const check = (failed: Exit.Exit<number, string>, died: Exit.Exit<number, string>) => {
      Assert.exitFail(failed, "boom")
      expect(failed).type.toBe<Exit.Failure<number, string>>()
      Assert.exitDie(died, new Error())
      expect(died).type.toBe<Exit.Failure<number, string>>()
    }
    expect(check).type.not.toBe<never>()
    expect(Assert.exitFail).type.not.toBeCallableWith(Exit.fail("boom"), 1)
    expect(Assert.causeFail).type.not.toBeCallableWith(Cause.fail("boom"), 1)
    expect(Assert.causeEquals).type.not.toBeCallableWith(Cause.fail("boom"), Cause.fail(1))
    expect(Assert.hasFails).type.not.toBeCallableWith(Option.none())
  })

  it("takes expected contents of the container's own types", () => {
    const option = Option.some(1) as Option.Option<number>
    const result = undefined as unknown as Result.Result<number, string>
    const exit = undefined as unknown as Exit.Exit<number, string>

    expect(Assert.some).type.not.toBeCallableWith(option, "one")
    expect(Assert.success).type.not.toBeCallableWith(result, "one")
    expect(Assert.failure).type.not.toBeCallableWith(result, 1)
    expect(Assert.exitSuccess).type.not.toBeCallableWith(exit, "one")
    expect(Assert.exitFailure).type.not.toBeCallableWith(exit, Cause.fail(1))
    expect(Assert.exitFailure).type.not.toBeCallableWith(exit, "boom")

    // A die or an interrupt is a cause of any error type
    expect(Assert.exitFailure).type.toBeCallableWith(exit, Cause.die("defect"))

    // The expected contents may be wider or read-only
    const rows = undefined as unknown as Result.Result<Array<number>, string>
    expect(Assert.success).type.toBeCallableWith(rows, [1] as ReadonlyArray<number>)
    expect(Assert.some).type.toBeCallableWith(Option.some([1]) as Option.Option<Array<number>>, [1] as const)
  })

  it("keeps Option, Result and Exit apart", () => {
    // One value per check: an asserting call narrows its argument even when it is rejected
    const exit = undefined as unknown as Exit.Exit<number, string>
    const result = undefined as unknown as Result.Result<number, string>
    const other = undefined as unknown as Result.Result<number, string>
    expect(Assert.isSuccess).type.not.toBeCallableWith(exit)
    expect(Assert.isExitSuccess).type.not.toBeCallableWith(result)
    expect(Assert.isSome).type.not.toBeCallableWith(other)
  })
})

describe("Assert collections", () => {
  it("takes an element of the iterable's own type", () => {
    expect(Assert.contains).type.not.toBeCallableWith("hello", "ell")
    expect(Assert.notContains).type.not.toBeCallableWith("hello", "ell")
    expect(Assert.containsAll).type.not.toBeCallableWith("hello", ["ell"])
    expect(Assert.containsAll).type.not.toBeCallableWith(["hello"], "ell")
    expect(Assert.containsAll).type.toBeCallableWith(new Set([1]), [1])
    expect(Assert.containsAll).type.not.toBeCallableWith([1], ["one"])
    expect(Assert.contains).type.toBeCallableWith([1, 2], 1)
    expect(Assert.contains).type.toBeCallableWith(new Set([[1]]), [1] as ReadonlyArray<number>)
    expect(Assert.contains).type.toBeCallableWith(new Map([["a", 1]]), ["a", 1] as const)
    expect(Assert.notContains).type.toBeCallableWith(["a"], "b", "label")
    expect(Assert.contains).type.not.toBeCallableWith([1, 2], "1")
    expect(Assert.allSatisfy([1, 2], (n) => n > 0)).type.toBe<void>()
    expect(Assert.noneSatisfy(new Set(["a"]), (s) => s.length === 0)).type.toBe<void>()
    expect(Assert.allSatisfy).type.not.toBeCallableWith([1], (element: string) => element === "1")
    expect(Assert.noneSatisfy).type.not.toBeCallableWith([1], (element: string) => element === "1")
    expect(Assert.someSatisfy).type.toBeCallableWith(
      [{ id: 1 }],
      (element: { readonly id: number }) => element.id === 1
    )
    expect(Assert.someSatisfy).type.not.toBeCallableWith([1], (element: string) => element === "1")
  })
})

describe("Assert kinds and collections", () => {
  it("narrows to the kind it checks", () => {
    const s: unknown = "a"
    Assert.isString(s)
    expect(s).type.toBe<string>()
    const n = 1 as number | string
    Assert.isNumber(n)
    expect(n).type.toBe<number>()
    const b: unknown = true
    Assert.isBoolean(b)
    expect(b).type.toBe<boolean>()
    const xs = [1] as Array<number> | undefined
    Assert.isArray(xs)
    expect(xs).type.toBe<Array<number>>()
    const u: unknown = []
    Assert.isArray(u)
    expect(u).type.toBe<ReadonlyArray<unknown>>()

    const body: unknown = {}
    Assert.isObject(body)
    expect(body.anything).type.toBe<unknown>()
    const json = {} as Schema.Json
    Assert.isObject(json)
    expect(json).type.toBe<Schema.Json & Record<PropertyKey, unknown>>()
    const either = {} as { readonly a: 1 } | ReadonlyArray<number> | string
    Assert.isObject(either)
    expect(either).type.toBe<{ readonly a: 1 }>()
  })

  it("sameMembers infers a shared element type", () => {
    expect(Assert.sameMembers).type.toBeCallableWith([1, 2], [2, 1])
    expect(Assert.sameMembers).type.toBeCallableWith(["a"] as Array<string>, ["a"] as ReadonlyArray<string>)
    expect(Assert.sameMembers).type.not.toBeCallableWith([1, 2], ["1"])
  })
})

describe("Assert soundness", () => {
  it("keeps every variant and property that a dynamic check leaves possible", () => {
    const checkKeys = (rec: Record<string, number | undefined>, key: string, list: Array<number | undefined>) => {
      Assert.hasProperty(rec, key)
      expect(rec["other"]).type.toBe<number | undefined>()
      Assert.propertyEquals(rec, key, 1)
      expect(rec["other"]).type.toBe<number | undefined>()
      const input: unknown = {}
      Assert.propertyEquals(input, "a" as "a" | "b", 1)
      expect(input).type.toBe<unknown>()
      Assert.hasProperty(list, 0 as number)
      expect(list[99]).type.toBe<number | undefined>()
    }
    expect(checkKeys).type.not.toBe<never>()

    type A = { readonly _tag: "A" }
    type B = { readonly _tag: "B" }
    type C = { readonly _tag: "C" }
    const checkUnion = (item: A | B | C, tag: "A" | "B") => {
      Assert.notHasTag(item, tag)
      expect(item).type.toBe<A | B | C>()
      Assert.hasTag(item, tag)
      expect(item).type.toBe<A | B>()
    }
    expect(checkUnion).type.not.toBe<never>()

    type Narrow = { readonly _tag: "A"; readonly a: number }
    type Wide = { readonly _tag: string; readonly b: string }
    const checkTags = (item: Narrow | Wide, tag: string) => {
      Assert.hasTag(item, tag)
      expect(item).type.toBe<Narrow | Wide>()
      Assert.hasTag(item, "A")
      expect(item).type.toBe<Narrow | (Wide & { readonly _tag: "A" })>()
    }
    expect(checkTags).type.not.toBe<never>()

    type Special = { readonly _tag: "Updated:name"; readonly special: boolean }
    type Templated = { readonly _tag: `Updated:${string}`; readonly diff: string }
    const checkDynamic = (
      event: Special | Templated,
      tag: Templated["_tag"],
      input: Record<string, number | undefined>
    ) => {
      Assert.notHasTag(event, tag)
      expect(event).type.toBe<Special | Templated>()
      Assert.hasProperty(input, tag)
      Assert.propertyEquals(input, tag, 1)
      expect(input["Updated:other"]).type.toBe<number | undefined>()
    }
    expect(checkDynamic).type.not.toBe<never>()

    const checkTemplates = (event: Special | Templated) => {
      Assert.hasTag(event, "Updated:name")
      expect(event).type.toBe<Special | (Templated & { readonly _tag: "Updated:name" })>()
    }
    expect(checkTemplates).type.not.toBe<never>()
  })

  it("requires an explicit Order for unions of numbers and other types", () => {
    expect(Assert.greaterThan).type.not.toBeCallableWith(2 as number | string, "abc")
    expect(Assert.lessThan).type.not.toBeCallableWith(new Date(0) as Date | number, 100)
    expect(Assert.between).type.not.toBeCallableWith(1 as number | string, 0, 2)
    expect(Assert.sorted).type.not.toBeCallableWith([1, "2", 3])
    expect(Assert.sorted).type.toBeCallableWith([1, 2, 3] as ReadonlyArray<1 | 2 | 3>)
    // The Order sets the type, so a literal on the left takes any bound of that type
    expect(Assert.greaterThan).type.toBeCallableWith("a" as "a" | "b", "c", { order: Order.String })
    expect(Assert.between).type.toBeCallableWith("b" as "a" | "b", "a", "c", { order: Order.String })
  })
})

describe("Assert return types", () => {
  it("returns what throws and match found", () => {
    const e = Assert.throws(() => {
      throw new CustomError("x")
    }, CustomError)
    expect(e).type.toBe<CustomError>()
    expect(e).type.not.toBe<any>()

    expect(Assert.throws(() => 1)).type.toBe<unknown>()
    expect(Assert.throws(() => 1, CustomError, "label")).type.toBe<CustomError>()
    expect(Assert.throws).type.not.toBeCallableWith(() => 1, /x/)
    expect(Assert.throws).type.not.toBeCallableWith(() => 1, () => true)
    expect(Assert.throws).type.not.toBeCallableWith(() => 1, CustomError, 404)

    // Built-in error constructors are callable too, yet still pick the class overload
    expect(Assert.throws(() => {
      throw new TypeError("x")
    }, TypeError)).type.toBe<TypeError>()
    expect(Assert.doesNotThrow(() => 1)).type.toBe<number>()
    expect(Assert.match("a", /a/)).type.toBe<RegExpExecArray>()
  })

  it("helper keeps the function type", () => {
    const check = Assert.helper((actual: number, expected: number): void => {
      Assert.equals(actual, expected)
    })
    expect(check).type.toBe<(actual: number, expected: number) => void>()
  })

  it("helper keeps an assertion function asserting where its name is declared with its type", () => {
    function checkNumber(value: unknown): asserts value is number {
      Assert.isNumber(value)
    }
    const declared: typeof checkNumber = Assert.helper(checkNumber)
    const value = 1 as number | string
    declared(value)
    expect(value).type.toBe<number>()

    const inferred = Assert.helper(checkNumber)
    // @ts-expect-error Assertions require every name in the call target to be declared with an explicit type annotation
    inferred(value)
  })
})
