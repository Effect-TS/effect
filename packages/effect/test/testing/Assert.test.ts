import { assert, describe, it } from "@effect/vitest"
import {
  Cause,
  Chunk,
  Context,
  Duration,
  Effect,
  Equal,
  Equivalence,
  Exit,
  Fiber,
  Hash,
  HashMap,
  Option,
  Order,
  Predicate,
  Redactable,
  Redacted,
  Result
} from "effect"
import { Assert } from "effect/testing"

class CustomError extends Error {
  readonly code: number
  constructor(message: string, code = 500) {
    super(message)
    this.name = "CustomError"
    this.code = code
  }
}

class SecretBox {
  readonly raw: string
  constructor(raw: string) {
    this.raw = raw
  }
  [Redactable.symbolRedactable]() {
    return `${this.raw.slice(0, 2)}***`
  }
}

class BadHash implements Equal.Equal {
  readonly id: number
  readonly salt: number
  constructor(id: number, salt: number) {
    this.id = id
    this.salt = salt
  }
  [Equal.symbol](that: unknown): boolean {
    return that instanceof BadHash && that.id === this.id
  }
  [Hash.symbol](): number {
    return Hash.number(this.id * 31 + this.salt)
  }
}

const catchAssertion = (f: () => void): Assert.AssertionError => {
  let caught: unknown
  try {
    f()
  } catch (err) {
    caught = err
  }
  assert.instanceOf(caught, Assert.AssertionError, "expected an AssertionError to be thrown")
  return caught
}

const lineOf = (error: { readonly stack?: string | undefined }): number =>
  Number(error.stack?.match(/Assert\.test\.ts:(\d+):/)?.[1] ?? 0)

const helperCheck = Assert.helper((actual: number, expected: number) => {
  Assert.equals(actual, expected)
})

const nestedHelper = Assert.helper((actual: number, expected: number) => {
  helperCheck(actual, expected)
})

describe("Assert", () => {
  describe("AssertionError and stack traces", () => {
    it("retains raw values, tracks presence of actual/expected, and formats messages", () => {
      const actual = { a: 1 }
      const expected = { a: 2 }
      const eqErr = catchAssertion(() => Assert.equals(actual, expected, "count"))
      assert.strictEqual(eqErr.operator, "equals")
      assert.strictEqual(eqErr.actual, actual)
      assert.strictEqual(eqErr.expected, expected)
      assert.strictEqual(eqErr.message, `count: expected {"a":2}, got {"a":1}`)

      const withUndefined = catchAssertion(() => Assert.equals(1 as number | undefined, undefined))
      assert.isTrue(Object.hasOwn(withUndefined, "expected"))
      assert.isUndefined(withUndefined.expected)

      const unary = catchAssertion(() => Assert.defined(undefined))
      assert.isTrue(Object.hasOwn(unary, "actual"))
      assert.isFalse(Object.hasOwn(unary, "expected"))

      const forced = catchAssertion(() => Assert.fail("forced"))
      assert.strictEqual(forced.message, "forced")
      assert.isFalse(Object.hasOwn(forced, "actual"))
      assert.isFalse(Object.hasOwn(forced, "expected"))
      assert.strictEqual(catchAssertion(() => Assert.fail()).message, "fail failed")
    })

    it("serializes distinct, bounded, circular-safe, and redacted diagnostics", () => {
      for (
        const [actual, expected] of [
          [new Set([1]), new Set([2])],
          [new Map([["x", 1]]), new Map([["x", 2]])],
          [Chunk.make(1), Chunk.make(2)],
          [HashMap.make(["id", 1]), HashMap.make(["id", 2])],
          [new Uint8Array([1]), new Uint8Array([2])],
          [-0, 0],
          [undefined, null],
          [new CustomError("same", 1), new CustomError("same", 2)]
        ] as const
      ) {
        const err = catchAssertion(() => Assert.strictEquals<unknown>(actual, expected))
        assert.isTrue(Object.is(err.actual, actual))
        const json = JSON.parse(JSON.stringify(err))
        assert.notStrictEqual(json.actual, json.expected)
        assert.strictEqual(json.operator, "strictEquals")
      }

      const secretErr = catchAssertion(() =>
        Assert.equals(
          { token: Redacted.make("secret-1"), box: new SecretBox("secret-2") },
          { token: Redacted.make("secret-3"), box: new SecretBox("secret-4") }
        )
      )
      for (const secret of ["secret-1", "secret-2", "secret-3", "secret-4"]) {
        assert.notInclude(secretErr.message, secret)
        assert.notInclude(JSON.stringify(secretErr), secret)
      }
      assert.include(secretErr.message, "<redacted>")

      const cycle: Record<string, unknown> = {}
      cycle.self = cycle
      const bounded = catchAssertion(() =>
        Assert.fail("cycle", { actual: cycle, expected: Array.from({ length: 10000 }, (_, i) => i) })
      )
      assert.include(bounded.message, "[Circular]")
      assert.include(bounded.message, "…")
      assert.isBelow(JSON.stringify(bounded).length, 10000)
    })

    it.effect("renders fibers as Fiber(id) without exposing their services", () => {
      class Private extends Context.Service<Private, { readonly token: string }>()("Private") {}
      return Effect.gen(function*() {
        const fiber = yield* Effect.fiber
        const err = catchAssertion(() => Assert.equals<unknown>({ fiber }, 1))
        assert.include(err.message, `Fiber(${fiber.id})`)
        assert.notInclude(err.message, "hidden-service-token")
        assert.notInclude(JSON.stringify(err), "hidden-service-token")
      }).pipe(Effect.provideService(Private, { token: "hidden-service-token" }))
    })

    it("points stack traces at the call site without internal Assert frames", () => {
      let callLine = 0
      const thrown = catchAssertion(() => {
        callLine = lineOf(new Error()) + 1
        Assert.equals(1, 2)
      })
      assert.strictEqual(lineOf(thrown), callLine)

      const firstFrame = (error: { readonly stack?: string | undefined }): string =>
        error.stack?.split("\n").find((line) => /^\s+at /.test(line)) ?? ""
      for (
        const failure of [
          catchAssertion(() => Assert.strictEquals(1 as number, 2)),
          catchAssertion(() => Assert.greaterThanOrEqualTo(1, 2)),
          catchAssertion(() => Assert.exitDie(Exit.succeed(1), "defect")),
          catchAssertion(() => Assert.causeFail(Cause.fail(1), 2)),
          catchAssertion(() => Assert.throws(() => 1, TypeError))
        ]
      ) {
        assert.include(firstFrame(failure), "Assert.test.ts")
      }

      const multiline = "bad input\n    at fake (fixture.ts:1:2)"
      const multiErr = catchAssertion(() => Assert.fail(multiline))
      assert.strictEqual(multiErr.message, multiline)
      assert.include(multiErr.stack?.split("\n")[1] ?? "", "Assert.test.ts")
      const pretty = Cause.prettyErrors(Cause.die(multiErr))[0]
      assert.strictEqual(pretty.message, multiline)
      assert.include(pretty.stack?.split("\n")[1] ?? "", "Assert.test.ts")
    })

    it("handles nonstandard prepareStackTrace formatters without masking AssertionError", () => {
      const errors = Error as { prepareStackTrace?: unknown }
      const original = Object.getOwnPropertyDescriptor(errors, "prepareStackTrace")
      const previous = errors.prepareStackTrace
      const failures: Array<unknown> = []
      try {
        for (
          const format of [
            () => [],
            () => {
              throw new Error("formatter")
            },
            () => "caller@file.js:2:3",
            (error: Error) => `${error}\n    at caller (file.js:2:3)`
          ]
        ) {
          errors.prepareStackTrace = format
          try {
            Assert.equals(1, 2)
          } catch (err) {
            failures.push(err)
          }
        }
      } finally {
        errors.prepareStackTrace = previous
        if (original) Object.defineProperty(errors, "prepareStackTrace", original)
        else delete errors.prepareStackTrace
      }
      assert.lengthOf(failures, 4)
      for (const failure of failures) assert.instanceOf(failure, Assert.AssertionError)
      if (typeof Error.captureStackTrace === "function" && !("Bun" in globalThis)) {
        assert.include((failures[2] as Assert.AssertionError).stack ?? "", "caller@file.js:2:3")
        assert.strictEqual((failures[3] as Assert.AssertionError).stack?.split("\n")[1], "    at caller (file.js:2:3)")
      }
    })

    it("helper rewrites AssertionError stacks for sync, nested, and async helpers while passing through other values", async () => {
      let line = 0
      const direct = catchAssertion(() => {
        line = lineOf(new Error()) + 1
        helperCheck(1, 2)
      })
      assert.strictEqual(lineOf(direct), line)

      const nested = catchAssertion(() => {
        line = lineOf(new Error()) + 1
        nestedHelper(1, 2)
      })
      assert.strictEqual(lineOf(nested), line)

      const asyncInner = Assert.helper(async (actual: number, expected: number) => {
        await new Promise((resolve) => setTimeout(resolve, 0))
        Assert.equals(actual, expected)
      })
      const asyncOuter = Assert.helper(async (actual: number, expected: number) => {
        await Promise.resolve()
        await asyncInner(actual, expected)
      })
      line = lineOf(new Error()) + 1
      const asyncErr = await asyncOuter(1, 2).then(() => undefined, (e: unknown) => e)
      assert.instanceOf(asyncErr, Assert.AssertionError)
      assert.strictEqual(lineOf(asyncErr), line)

      // Deep sync recursion still points at the helper caller after unwinding
      const recurse = (n: number): number => n === 0 ? Assert.fail("deep") : 1 + recurse(n - 1)
      const deepHelper = Assert.helper(() => recurse(30))
      const deepErr = catchAssertion(() => {
        line = lineOf(new Error()) + 1
        deepHelper()
      })
      assert.strictEqual(lineOf(deepErr), line)

      // Non-AssertionError keeps its own stack synchronously and asynchronously
      const buggy = Assert.helper(() => {
        line = lineOf(new Error()) + 1
        throw new TypeError("bug")
      })
      assert.strictEqual(lineOf(Assert.throws(() => buggy(), TypeError)), line)
      const asyncBuggy = Assert.helper(async () => {
        await Promise.resolve()
        line = lineOf(new Error()) + 1
        throw new TypeError("async bug")
      })
      const asyncBugErr = await asyncBuggy().then(() => undefined, (e: unknown) => e)
      assert.instanceOf(asyncBugErr, TypeError)
      assert.strictEqual(lineOf(asyncBugErr), line)

      // Preserves identity of frozen AssertionError, Effects, Exits, custom thenables, and properties
      const frozen = Object.freeze(new Assert.AssertionError({ message: "frozen" }))
      assert.strictEqual(
        catchAssertion(Assert.helper(() => {
          throw frozen
        })),
        frozen
      )
      const key = Symbol()
      const identity = Assert.helper(
        Object.assign(function identity<A>(value: A) {
          return value
        }, { tag: 1, [key]: "kept" })
      )
      assert.strictEqual(identity.name, "identity")
      assert.strictEqual(identity.tag, 1)
      assert.strictEqual(identity[key], "kept")
      const thenable = {
        // oxlint-disable-next-line unicorn/no-thenable -- exercise custom thenable passthrough
        then() {
          throw new Error("should not assimilate")
        }
      }
      for (const value of [Effect.fail(frozen), Exit.fail(frozen), thenable]) {
        assert.strictEqual(identity(value), value)
      }

      // Keeps original stack when stackTraceLimit is 0
      const originalErr = catchAssertion(() => Assert.fail("original"))
      const rethrow = Assert.helper(() => {
        throw originalErr
      })
      const prevLimit = Error.stackTraceLimit
      try {
        Error.stackTraceLimit = 0
        assert.strictEqual(catchAssertion(rethrow).stack, originalErr.stack)
      } finally {
        Error.stackTraceLimit = prevLimit
      }
    })
  })

  describe("equality, hashing, and control flow", () => {
    it("equals and notEquals use Equal.equals by default and support custom Equivalence", () => {
      for (
        const [a, b] of [
          [Number.NaN, Number.NaN],
          [-0, 0],
          [{ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }],
          [new Map([["a", { x: 1 }]]), new Map([["a", { x: 1 }]])],
          [new Set([{ x: 1 }]), new Set([{ x: 1 }])],
          [Option.some(Duration.seconds(1)), Option.some(Duration.millis(1000))],
          [HashMap.make(["a", 1], ["b", 2]), HashMap.make(["b", 2], ["a", 1])],
          [Redacted.make("pw"), Redacted.make("pw")]
        ] as const
      ) {
        Assert.equals(a, b)
        Assert.sameHash(a, b)
        catchAssertion(() => Assert.notEquals(a, b))
      }

      Assert.notEquals({ a: 1 }, { a: 2 })
      catchAssertion(() => Assert.equals({ a: 1 }, { a: 2 }))

      const byId = Equivalence.mapInput(Equivalence.strictEqual<number>(), (p: { readonly id: number }) => p.id)
      Assert.equals({ id: 1, name: "Ada" }, { id: 1, name: "Grace" }, { equivalence: byId })
      Assert.notEquals({ id: 1, name: "Ada" }, { id: 2, name: "Ada" }, { equivalence: byId })
      catchAssertion(() => Assert.notEquals({ id: 1, name: "Ada" }, { id: 1, name: "Grace" }, { equivalence: byId }))

      // Mutable test data: snapshots and custom Equivalence reflect updates after mutation
      const log = ["a"]
      const snap1 = [...log]
      Assert.equals(snap1, ["a"])
      log.push("b")
      const snap2 = [...log]
      Assert.notEquals(snap2, snap1)
      Assert.equals(snap2, ["a", "b"])
      Assert.sameHash(snap2, ["a", "b"])

      const state = { id: 1, name: "Ada" }
      const baseline = { id: 1, name: "Grace" }
      Assert.equals(state, baseline, { equivalence: byId })
      state.id = 2
      Assert.notEquals(state, baseline, { equivalence: byId })
    })

    it("sameHash diagnoses broken hashes and strictEquals compares via Object.is", () => {
      const left = new BadHash(1, 0)
      const right = new BadHash(1, 7)
      Assert.isTrue(left[Equal.symbol](right))
      Assert.notEquals(left, right)
      assert.include(
        catchAssertion(() => Assert.sameHash(left, right)).message,
        `hash ${Hash.hash(left)} is not ${Hash.hash(right)}`
      )

      const obj = { a: 1 }
      Assert.strictEquals(obj, obj)
      Assert.strictEquals(Number.NaN, Number.NaN)
      Assert.notStrictEquals(obj, { a: 1 })
      Assert.notStrictEquals(-0, 0)
      assert.include(catchAssertion(() => Assert.strictEquals(-0, 0)).message, "Object.is")
      catchAssertion(() => Assert.notStrictEquals(obj, obj))
    })

    it("fail and unreachable throw AssertionError with provided details", () => {
      const failed = catchAssertion(() => Assert.fail("nope", { actual: 1, expected: undefined }))
      assert.strictEqual(failed.message, "nope: expected undefined, got 1")
      assert.isTrue(Object.hasOwn(failed, "expected"))
      assert.strictEqual(catchAssertion(() => Assert.unreachable("x" as never)).actual, "x")
      assert.isFalse(Object.hasOwn(catchAssertion(() => Assert.unreachable()), "actual"))
    })
  })

  describe("ordering", () => {
    it("compares numbers by default, rejects NaN, and supports custom Orders", () => {
      Assert.greaterThan(2, 1, "gt")
      Assert.greaterThanOrEqualTo(2, 2)
      Assert.lessThan(1, 2)
      Assert.lessThanOrEqualTo(1, 1)
      Assert.between(1, 1, 3, "range")
      Assert.between(3, 1, 3)

      for (
        const failing of [
          () => Assert.greaterThan(1, 1),
          () => Assert.greaterThanOrEqualTo(1, 2),
          () => Assert.lessThan(2, 1),
          () => Assert.lessThanOrEqualTo(2, 1),
          () => Assert.between(4, 1, 3),
          () => Assert.lessThan(Number.NaN, 1),
          () => Assert.between(1, Number.NaN, 2),
          () => Assert.greaterThan("2" as any, 1)
        ]
      ) {
        catchAssertion(failing)
      }

      Assert.greaterThan(Duration.seconds(2), Duration.seconds(1), { order: Duration.Order })
      Assert.between("b", "a", "c", { order: Order.String })
      Assert.lessThan(Number.NaN, 1, { order: Order.Number })
    })

    it("sorted checks ascending, descending, and strict order and closes iterators on failure", () => {
      Assert.sorted([], "empty")
      Assert.sorted([1, 2, 2, 3])
      Assert.sorted([3, 2, 2, 1], { order: Order.flip(Order.Number) })
      catchAssertion(() => Assert.sorted([1, 2, 2], { strict: true }))
      catchAssertion(() => Assert.sorted([1, Number.NaN]))
      catchAssertion(() => Assert.sorted(123 as any))

      let closed = false
      function* values() {
        try {
          yield 1
          yield 3
          yield 2
          throw new Error("read past violation")
        } finally {
          closed = true
        }
      }
      const err = catchAssertion(() => Assert.sorted(values(), { message: "items" }))
      assert.isTrue(closed)
      assert.deepStrictEqual(err.actual, [3, 2])
      assert.strictEqual(err.message, "items: expected values in ascending order at indices 1 and 2, got [3,2]")
    })

    it("closeTo compares numbers within tolerance and validates delta", () => {
      Assert.closeTo(0.1 + 0.2, 0.3)
      Assert.closeTo(10, 10.5, 0.5)
      Assert.closeTo(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)
      for (
        const failing of [
          () => Assert.closeTo(10, 11, 0.5),
          () => Assert.closeTo(Number.NaN, Number.NaN),
          () => Assert.closeTo(1, 1, -1),
          () => Assert.closeTo(1, 1, Number.NaN),
          () => Assert.closeTo(1, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)
        ]
      ) {
        catchAssertion(failing)
      }
    })
  })

  describe("Option, Result, Exit, and Cause", () => {
    it("asserts Option and Result variants and payloads using Equal", () => {
      const some: Option.Option<Duration.Duration> = Option.some(Duration.seconds(1))
      const none: Option.Option<Duration.Duration> = Option.none()
      Assert.isSome(some)
      Assert.some(some, Duration.millis(1000))
      Assert.isNone(none)

      const ok: Result.Result<Chunk.Chunk<number>, string> = Result.succeed(Chunk.make(1, 2))
      const err: Result.Result<Chunk.Chunk<number>, string> = Result.fail("boom")
      Assert.isSuccess(ok)
      Assert.success(ok, Chunk.make(1, 2))
      Assert.isFailure(err)
      Assert.failure(err, "boom")

      for (
        const failing of [
          () => Assert.isSome(none),
          () => Assert.isNone(some),
          () => Assert.some(some, Duration.seconds(2)),
          () => Assert.some(undefined, Duration.seconds(1)),
          () => Assert.isSuccess(err),
          () => Assert.isFailure(ok),
          () => Assert.success(ok, Chunk.make(1)),
          () => Assert.failure(ok, "boom"),
          () => (Assert.isSome as any)(ok),
          () => (Assert.isSuccess as any)(null)
        ]
      ) {
        catchAssertion(failing)
      }
    })

    it("asserts Exit and Cause variants, reason predicates, and custom annotations", () => {
      class RequestId extends Context.Service<RequestId, string>()("RequestId") {}
      const interrupted = Cause.combine(Cause.interrupt(1), Cause.interrupt(2))
      const mixed = Cause.combine(interrupted, Cause.combine(Cause.fail("boom"), Cause.die("defect")))

      for (const value of [mixed, Exit.failCause(mixed)]) {
        Assert.hasFails(value)
        Assert.hasDies(value)
        Assert.hasInterrupts(value)
        catchAssertion(() => Assert.hasInterruptsOnly(value))
      }
      Assert.hasInterruptsOnly(interrupted)
      Assert.hasInterruptsOnly(Exit.failCause(interrupted))

      Assert.isExitSuccess(Exit.succeed(1))
      Assert.exitSuccess(Exit.succeed({ a: 1 }), { a: 1 })
      Assert.isExitFailure(Exit.fail("boom"))
      Assert.exitFailure(Exit.fail("boom"), Cause.fail("boom"))
      Assert.exitFail(Exit.fail({ code: 42 }), { code: 42 })
      Assert.exitDie(Exit.die("defect"), "defect")
      Assert.causeEquals(mixed, Cause.combine(interrupted, Cause.combine(Cause.fail("boom"), Cause.die("defect"))))
      Assert.causeFail(Cause.fail({ code: 42 }), { code: 42 })
      Assert.causeDie(Cause.die("defect"), "defect")

      const annotated = Cause.annotate(Cause.fail("e1"), Context.make(RequestId, "req-1"))
      Assert.causeEquals(annotated, Cause.annotate(Cause.fail("e1"), Context.make(RequestId, "req-1")))

      for (
        const failing of [
          () => Assert.hasFails(Exit.succeed(1)),
          () => Assert.hasDies(Cause.fail("boom")),
          () => Assert.hasInterrupts(Cause.empty),
          () => Assert.causeEquals(annotated, Cause.fail("e1")),
          () => Assert.causeFail(mixed, "boom"),
          () => Assert.causeDie(mixed, "defect"),
          () => Assert.exitFail(Exit.failCause(mixed), "boom"),
          () => Assert.exitDie(Exit.succeed(1), "defect"),
          () => (Assert.exitFailure as any)(Exit.fail("boom"), "not-a-cause")
        ]
      ) {
        catchAssertion(failing)
      }
    })

    it.effect("ignores runtime stack trace annotations when matching traced and interrupted exits", () =>
      Effect.gen(function*() {
        const traced = Effect.fn("traced")(function*() {
          return yield* Effect.fail(new CustomError("boom", 404))
        })
        const exit = yield* Effect.exit(traced())
        Assert.isExitFailure(exit)
        Assert.isTrue(Cause.reasonAnnotations(exit.cause.reasons[0]).mapUnsafe.has(Cause.StackTrace.key))
        const found = Cause.findError(exit.cause)
        Assert.isSuccess(found)
        Assert.exitFailure(exit, Cause.fail(found.success))
        Assert.exitFail(exit, found.success)
        Assert.causeFail(exit.cause, found.success)

        const fiber = yield* Effect.forkChild(Effect.never)
        yield* Fiber.interrupt(fiber)
        const interruptedExit = yield* Fiber.await(fiber)
        Assert.isExitFailure(interruptedExit)
        Assert.hasInterruptsOnly(interruptedExit)
        const reason = interruptedExit.cause.reasons[0]
        Assert.hasTag(reason, "Interrupt")
        Assert.exitFailure(interruptedExit, Cause.interrupt(reason.fiberId))
      }))
  })

  describe("booleans, nullability, types, objects, and strings", () => {
    it("checks booleans, nullability, present, and guards", () => {
      Assert.isTrue(true)
      Assert.isFalse(false)
      Assert.ok("ok")
      Assert.falsy(0)
      Assert.defined(null)
      Assert.isUndefined(undefined)
      Assert.isNull(null)
      Assert.notNull(undefined)
      Assert.notNullish(0)
      Assert.nullish(null)
      Assert.nullish(undefined)
      assert.strictEqual(Assert.present(0), 0)

      const val: unknown = "effect"
      Assert.satisfies(val, Predicate.isString)
      Assert.isString(val)
      Assert.isNumber(Number.NaN)
      Assert.isNaN(Number.NaN)
      Assert.isBoolean(false)
      Assert.isArray([])
      Assert.isObject({ a: 1 })
      Assert.instanceOf(new CustomError("e"), CustomError)
      Assert.notInstanceOf(new Error("e"), CustomError)

      for (
        const failing of [
          () => Assert.isTrue(1),
          () => Assert.isFalse(0),
          () => Assert.ok(0),
          () => Assert.falsy(1),
          () => Assert.defined(undefined),
          () => Assert.present(null),
          () => Assert.isUndefined(null),
          () => Assert.isNull(undefined),
          () => Assert.notNull(null),
          () => Assert.notNullish(undefined),
          () => Assert.nullish(0),
          () => Assert.satisfies(1, (n) => n > 2),
          () => Assert.isString(1),
          () => Assert.isNumber("1"),
          () => Assert.isBoolean(0),
          () => Assert.isArray({ length: 0 }),
          () => Assert.isObject([]),
          () => Assert.isNaN("NaN"),
          () => Assert.instanceOf(new Error("e"), CustomError),
          () => Assert.instanceOf({}, {} as any),
          () => Assert.notInstanceOf(new CustomError("e"), Error)
        ]
      ) {
        catchAssertion(failing)
      }

      assert.throws(
        () =>
          Assert.satisfies(1, () => {
            throw new RangeError("boom")
          }),
        RangeError
      )
    })

    it("checks properties and tags without invoking getters or leaking redactables", () => {
      let reads = 0
      const withGetter = {
        get field() {
          reads++
          throw new Error("getter read")
        }
      }
      Assert.hasProperty(withGetter, "field")
      JSON.stringify(catchAssertion(() => Assert.notHasProperty(withGetter, "field")))
      assert.strictEqual(reads, 0)

      Assert.propertyEquals({ a: Chunk.make(1) }, "a", Chunk.make(1))
      Assert.propertyEquals({ a: undefined }, "a", undefined)
      Assert.notHasProperty({ a: 1 }, "b")
      catchAssertion(() => Assert.propertyEquals({}, "a", undefined))
      catchAssertion(() => Assert.propertyEquals({ a: 1 }, "a", 2))

      const opt: Option.Option<number> = Option.some(1)
      Assert.notHasTag(opt, "None")
      catchAssertion(() => Assert.hasTag(opt, "None"))
      catchAssertion(() => Assert.notHasTag(opt, "Some"))
      Assert.hasTag(opt, "Some")
      catchAssertion(() => Assert.hasTag(undefined as Option.Option<number> | undefined, "Some"))

      const secret = new SecretBox("top-secret")
      const secretPropErr = catchAssertion(() => Assert.propertyEquals(secret, "raw", "other"))
      assert.strictEqual(secretPropErr.actual, secret)
      assert.notInclude(secretPropErr.message, "top-secret")

      const secretTagged = { _tag: "secret-tag", [Redactable.symbolRedactable]: () => "masked" }
      for (
        const err of [
          catchAssertion(() => Assert.hasTag(secretTagged, "other")),
          catchAssertion(() => Assert.notHasTag(secretTagged, "secret-tag"))
        ]
      ) {
        assert.notInclude(err.message, "secret-tag")
        assert.notInclude(JSON.stringify(err), "secret-tag")
      }
    })

    it("checks string assertions without mutating RegExp.lastIndex", () => {
      const re = /foo/g
      re.lastIndex = 5
      assert.strictEqual(Assert.match("foo bar", re)[0], "foo")
      assert.strictEqual(re.lastIndex, 5)
      Assert.notMatch("bar", re)
      assert.strictEqual(re.lastIndex, 5)
      assert.strictEqual(Assert.match("ba", /b/y)[0], "b")
      catchAssertion(() => Assert.match("ab", /b/y))
      catchAssertion(() => Assert.notMatch("foo", /foo/))
      catchAssertion(() => Assert.match("abc", "abc" as any))
      catchAssertion(() => Assert.notMatch("abc", "abc" as any))

      Assert.includes("effect-testing", "ct-te")
      Assert.notIncludes("effect-testing", "vitest")
      Assert.startsWith("effect-testing", "effect")
      Assert.endsWith("effect-testing", "testing")
      for (
        const failing of [
          () => Assert.includes("effect", "vitest"),
          () => Assert.notIncludes("effect", "ff"),
          () => Assert.startsWith("effect", "x"),
          () => Assert.endsWith("effect", "x"),
          () => (Assert.includes as any)(undefined, "x")
        ]
      ) {
        catchAssertion(failing)
      }
    })
  })

  describe("collections and synchronous exceptions", () => {
    it("checks membership, predicates, and unordered multisets by Equal without re-iterating", () => {
      Assert.contains([{ id: 1 }, { id: 2 }], { id: 2 })
      Assert.contains(new Set([Option.some(1)]), Option.some(1))
      Assert.notContains([1, 2], 3)
      catchAssertion(() => Assert.contains([1, 2], 3))
      catchAssertion(() => Assert.notContains([{ id: 1 }], { id: 1 }))
      assert.include(catchAssertion(() => Assert.contains("hello" as any, "ell")).message, "includes or notIncludes")

      function* shortCircuit() {
        yield { id: 2 }
        yield { id: 1 }
        throw new Error("read past required")
      }
      Assert.containsAll(shortCircuit(), [{ id: 1 }, { id: 2 }, { id: 1 }])
      assert.strictEqual(catchAssertion(() => Assert.containsAll([1, 2], [2, 3], "ids")).message, "ids: missing [3]")

      Assert.sameMembers([3, 1, 2], [1, 2, 3])
      Assert.sameMembers([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 1 }])
      Assert.endsWith(
        catchAssertion(() => Assert.sameMembers([1, 1, 2], [1, 2, 2])).message,
        "(missing [2], not expected [1])"
      )
      class Colliding implements Equal.Equal {
        readonly id: number
        constructor(id: number) {
          this.id = id
        }
        [Equal.symbol](that: unknown): boolean {
          return that instanceof Colliding && that.id === this.id
        }
        [Hash.symbol](): number {
          return 0
        }
      }
      Assert.sameMembers([new Colliding(1), new Colliding(2)], [new Colliding(2), new Colliding(1)])
      catchAssertion(() =>
        Assert.sameMembers([new Colliding(1), new Colliding(1)], [new Colliding(1), new Colliding(2)])
      )
      const iterErr = catchAssertion(() => Assert.sameMembers([1].values(), [2].values()))
      assert.deepStrictEqual(iterErr.actual, [1])
      assert.deepStrictEqual(iterErr.expected, [2])

      Assert.allSatisfy(Chunk.make(1, 2), (n) => n > 0)
      Assert.someSatisfy([1, 2], (n) => n === 2)
      Assert.noneSatisfy(new Set([1, 3]), (n) => n % 2 === 0)
      Assert.allSatisfy([], () => assert.fail("called on empty"))
      Assert.noneSatisfy([], () => assert.fail("called on empty"))
      catchAssertion(() => Assert.someSatisfy([], () => true))

      let reads = 0
      const singlePass = {
        *[Symbol.iterator]() {
          reads++
          yield 1
          throw new Error("read past deciding element")
        }
      }
      const allErr = catchAssertion(() => Assert.allSatisfy(singlePass, (n) => n > 1))
      JSON.stringify(allErr)
      assert.strictEqual(reads, 1)
    })

    it("throws and doesNotThrow return values, check classes, reject promises, and validate inputs", () => {
      const error = new CustomError("boom", 404)
      assert.strictEqual(
        Assert.throws(() => {
          throw error
        }, CustomError),
        error
      )
      assert.strictEqual(
        Assert.throws(() => {
          throw undefined
        }),
        undefined
      )
      const wrongClass = catchAssertion(() =>
        Assert.throws(() => {
          throw error
        }, TypeError)
      )
      assert.strictEqual(wrongClass.cause, error)
      catchAssertion(() => Assert.throws(() => 1))
      catchAssertion(() => Assert.throws(null as any))
      catchAssertion(() =>
        Assert.throws(() => {
          throw error
        }, {} as any)
      )

      const eff = Effect.sync(() => 1)
      assert.strictEqual(Assert.doesNotThrow(() => eff), eff)
      assert.strictEqual(
        catchAssertion(() =>
          Assert.doesNotThrow(() => {
            throw error
          })
        ).cause,
        error
      )
      catchAssertion(() => Assert.doesNotThrow(null as any))

      assert.include(catchAssertion(() => Assert.throws(() => Promise.reject(1))).message, "Promise")
      assert.include(catchAssertion(() => Assert.doesNotThrow(() => Promise.reject(1))).message, "Promise")

      class SecretError extends Error {
        [Redactable.symbolRedactable]() {
          return "<redacted>"
        }
      }
      const redacted = catchAssertion(() =>
        Assert.throws(() => {
          throw new SecretError("TOP-SECRET")
        }, TypeError)
      )
      assert.notInclude(redacted.message, "TOP-SECRET")
      assert.notInclude(JSON.stringify(redacted), "TOP-SECRET")
    })
  })
})
