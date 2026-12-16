import { describe, it } from "@effect/vitest"
import { Chunk, Equal, Equivalence, flow, identity, Option, pipe, Result, String as Str } from "effect"
import { Assert } from "effect/testing"
import { inspect } from "node:util"
import { withIgnoredProperties } from "./utils/structFields.ts"

describe("Result", () => {
  describe("Constructors", () => {
    it("succeed creates a Success value", () => {
      const result = Result.succeed(42)
      Assert.isTrue(Result.isSuccess(result))
      Assert.strictEquals(result.success, 42)
    })

    it("fail creates a Failure value", () => {
      const result = Result.fail("err")
      Assert.isTrue(Result.isFailure(result))
      Assert.strictEquals(result.failure, "err")
    })

    it("void", () => {
      Assert.equals(Result.void, Result.succeed(undefined))
    })

    it("try", () => {
      Assert.success(Result.try(() => 1), 1)
      Assert.failure(
        Result.try(() => {
          throw "b"
        }),
        "b"
      )
      Assert.success(Result.try({ try: () => 1, catch: (e) => new Error(String(e)) }), 1)
      Assert.failure(
        Result.try({
          try: () => {
            throw "b"
          },
          catch: (e) => new Error(String(e))
        }),
        new Error("b")
      )
    })

    it("fromNullishOr", () => {
      Assert.failure(Result.fromNullishOr(null, () => "fallback"), "fallback")
      Assert.failure(Result.fromNullishOr(undefined, () => "fallback"), "fallback")
      Assert.success(Result.fromNullishOr(1, () => "fallback"), 1)
      // data-last
      Assert.failure(pipe(null as string | null, Result.fromNullishOr(() => "fallback")), "fallback")
      Assert.success(pipe(1 as number | null, Result.fromNullishOr(() => "fallback")), 1)
    })

    it("fromOption", () => {
      Assert.failure(Result.fromOption(Option.none(), () => "none"), "none")
      Assert.success(Result.fromOption(Option.some(1), () => "none"), 1)
      // data-last
      Assert.failure(pipe(Option.none(), Result.fromOption(() => "none")), "none")
      Assert.success(pipe(Option.some(1), Result.fromOption(() => "none")), 1)
    })

    it("succeedNone", () => {
      Assert.equals(Result.succeedNone, Result.succeed(Option.none()))
    })

    it("succeedSome", () => {
      Assert.success(Result.succeedSome(1), Option.some(1))
    })
  })

  describe("Methods", () => {
    it("toString", () => {
      Assert.strictEquals(
        String(Result.succeed(1)),
        `success(1)`
      )
      Assert.strictEquals(
        String(Result.fail("e")),
        `failure("e")`
      )
      Assert.strictEquals(
        String(Result.succeed(Chunk.make(1, 2, 3))),
        `success(Chunk([1,2,3]))`
      )
      Assert.strictEquals(
        String(Result.fail(Chunk.make(1, 2, 3))),
        `failure(Chunk([1,2,3]))`
      )
      Assert.strictEquals(
        String(Result.succeed(Option.some(1))),
        `success(some(1))`
      )
      Assert.strictEquals(
        String(Result.fail(Option.none())),
        `failure(none())`
      )
    })

    it("toJSON", () => {
      Assert.equals(Result.succeed(1).toJSON(), { _id: "Result", _tag: "Success", success: 1 })
      Assert.equals(Result.fail("e").toJSON(), { _id: "Result", _tag: "Failure", failure: "e" })
    })

    it("inspect", () => {
      Assert.equals(inspect(Result.succeed(1)), inspect({ _id: "Result", _tag: "Success", success: 1 }))
      Assert.equals(inspect(Result.fail("e")), inspect({ _id: "Result", _tag: "Failure", failure: "e" }))
    })

    it("Equal trait compares matching tags and values", () => {
      Assert.isTrue(Equal.equals(Result.succeed(1), Result.succeed(1)))
      Assert.isTrue(Equal.equals(Result.fail("e"), Result.fail("e")))
      Assert.isFalse(Equal.equals(Result.succeed(1), Result.fail("e")))
      Assert.isFalse(Equal.equals(Result.fail("e"), Result.succeed(1)))
    })

    it("pipe composes Result operations", () => {
      Assert.success(Result.succeed(1).pipe(Result.map((n) => n + 1)), 2)
    })
  })

  describe("Type Guards", () => {
    it("isResult", () => {
      Assert.isTrue(pipe(Result.succeed(1), Result.isResult))
      Assert.isTrue(pipe(Result.fail("e"), Result.isResult))
      Assert.isFalse(pipe(Option.some(1), Result.isResult))
    })

    it("isFailure", () => {
      Assert.isFalse(Result.isFailure(Result.succeed(1)))
      Assert.isTrue(Result.isFailure(Result.fail(1)))
    })

    it("isSuccess", () => {
      Assert.isTrue(Result.isSuccess(Result.succeed(1)))
      Assert.isFalse(Result.isSuccess(Result.fail(1)))
    })
  })

  describe("Getters", () => {
    it("getSuccess", () => {
      Assert.some(pipe(Result.succeed(1), Result.getSuccess), 1)
      Assert.isNone(pipe(Result.fail("a"), Result.getSuccess))
    })

    it("getFailure", () => {
      Assert.isNone(pipe(Result.succeed(1), Result.getFailure))
      Assert.some(pipe(Result.fail("e"), Result.getFailure), "e")
    })

    it("getOrElse", () => {
      Assert.strictEquals(Result.getOrElse(Result.succeed(1), (error) => error + "!"), 1)
      Assert.strictEquals(Result.getOrElse(Result.fail("not a number"), (error) => error + "!"), "not a number!")
      // data-last
      Assert.strictEquals(pipe(Result.succeed(1), Result.getOrElse((error) => error + "!")), 1)
      Assert.strictEquals(pipe(Result.fail("not a number"), Result.getOrElse((error) => error + "!")), "not a number!")
    })

    it("getOrNull", () => {
      Assert.strictEquals(Result.getOrNull(Result.succeed(1)), 1)
      Assert.isNull(Result.getOrNull(Result.fail("a")))
    })

    it("getOrUndefined", () => {
      Assert.strictEquals(Result.getOrUndefined(Result.succeed(1)), 1)
      Assert.isUndefined(Result.getOrUndefined(Result.fail("a")))
    })

    it("getOrThrowWith", () => {
      Assert.strictEquals(pipe(Result.succeed(1), Result.getOrThrowWith((e) => new Error(`Unexpected Err: ${e}`))), 1)
      Assert.throws(() => pipe(Result.fail("e"), Result.getOrThrowWith((e) => new Error(`Unexpected Err: ${e}`))))
      // data-first
      Assert.strictEquals(Result.getOrThrowWith(Result.succeed(1), (e) => new Error(`Unexpected Err: ${e}`)), 1)
      Assert.throws(() => Result.getOrThrowWith(Result.fail("e"), (e) => new Error(`Unexpected Err: ${e}`)))
    })

    it("getOrThrow", () => {
      Assert.strictEquals(pipe(Result.succeed(1), Result.getOrThrow), 1)
      Assert.strictEquals(Assert.throws(() => pipe(Result.fail(new Error("e")), Result.getOrThrow), Error).message, "e")
    })

    it("merge", () => {
      Assert.equals(Result.merge(Result.succeed(1)), 1)
      Assert.equals(Result.merge(Result.fail("a")), "a")
    })
  })

  describe("Mapping", () => {
    it("map", () => {
      const f = Result.map(Str.length)
      const failure = Result.fail("s")
      Assert.success(pipe(Result.succeed("abc"), f), 3)
      Assert.strictEquals(pipe(failure, f), failure)
      // data-first
      Assert.success(Result.map(Result.succeed("abc"), Str.length), 3)
      Assert.strictEquals(Result.map(failure, Str.length), failure)
    })

    it("mapBoth", () => {
      const f = Result.mapBoth({
        onFailure: Str.length,
        onSuccess: (n: number) => n > 2
      })
      Assert.success(pipe(Result.succeed(1), f), false)
      Assert.failure(pipe(Result.fail("a"), f), 1)
      // data-first
      Assert.success(
        Result.mapBoth(Result.succeed(1), {
          onFailure: Str.length,
          onSuccess: (n: number) => n > 2
        }),
        false
      )
      Assert.failure(
        Result.mapBoth(Result.fail("a"), {
          onFailure: Str.length,
          onSuccess: (n: number) => n > 2
        }),
        1
      )
    })

    it("mapError", () => {
      const f = Result.mapError((n: number) => n * 2)
      const success = Result.succeed("a")
      Assert.strictEquals(pipe(success, f), success)
      Assert.failure(pipe(Result.fail(1), f), 2)
      // data-first
      Assert.strictEquals(Result.mapError(success, (n: number) => n * 2), success)
      Assert.failure(Result.mapError(Result.fail(1), (n) => n * 2), 2)
    })

    it("tap", () => {
      let sideEffect = 0
      const success = pipe(
        Result.succeed(42),
        Result.tap((n) => {
          sideEffect = n
        })
      )
      Assert.success(success, 42)
      Assert.strictEquals(sideEffect, 42)

      // failure path: side effect should not run
      let failureSideEffect = 0
      const failure = pipe(
        Result.fail("err") as Result.Result<number, string>,
        Result.tap((n) => {
          failureSideEffect = n
        })
      )
      Assert.failure(failure, "err")
      Assert.strictEquals(failureSideEffect, 0)

      // data-first
      let sideEffect2 = 0
      const success2 = Result.tap(Result.succeed(10), (n) => {
        sideEffect2 = n
      })
      Assert.success(success2, 10)
      Assert.strictEquals(sideEffect2, 10)
    })
  })

  describe("Pattern Matching", () => {
    it("match handles failure and success cases", () => {
      const onFailure = (s: string) => `failure${s.length}`
      const onSuccess = (s: string) => `success${s.length}`
      const match = Result.match({ onFailure, onSuccess })
      Assert.strictEquals(match(Result.fail("abc")), "failure3")
      Assert.strictEquals(match(Result.succeed("abc")), "success3")
      // data-first
      Assert.strictEquals(Result.match(Result.fail("abc"), { onFailure, onSuccess }), "failure3")
      Assert.strictEquals(Result.match(Result.succeed("abc"), { onFailure, onSuccess }), "success3")
    })
  })

  describe("Utils", () => {
    it("flip", () => {
      Assert.failure(Result.flip(Result.succeed("a")), "a")
      Assert.success(Result.flip(Result.fail("b")), "b")
    })

    it("liftPredicate", () => {
      const isPositivePredicate = (n: number) => n > 0
      const onPositivePredicateError = (n: number) => `${n} is not positive`
      const isNumberRefinement = (n: string | number): n is number => typeof n === "number"
      const onNumberRefinementError = (n: string | number) => `${n} is not a number`

      Assert.success(
        pipe(1, Result.liftPredicate(isPositivePredicate, onPositivePredicateError)),
        1
      )
      Assert.failure(
        pipe(-1, Result.liftPredicate(isPositivePredicate, onPositivePredicateError)),
        "-1 is not positive"
      )
      Assert.success(
        pipe(1, Result.liftPredicate(isNumberRefinement, onNumberRefinementError)),
        1
      )
      Assert.failure(
        pipe("string", Result.liftPredicate(isNumberRefinement, onNumberRefinementError)),
        "string is not a number"
      )

      Assert.success(
        Result.liftPredicate(1, isPositivePredicate, onPositivePredicateError),
        1
      )
      Assert.failure(
        Result.liftPredicate(-1, isPositivePredicate, onPositivePredicateError),
        "-1 is not positive"
      )
      Assert.success(
        Result.liftPredicate(1, isNumberRefinement, onNumberRefinementError),
        1
      )
      Assert.failure(
        Result.liftPredicate("string", isNumberRefinement, onNumberRefinementError),
        "string is not a number"
      )
    })
  })

  describe("Filtering", () => {
    it("filterOrFail", () => {
      Assert.success(Result.filterOrFail(Result.succeed(1), (n) => n > 0, () => "a"), 1)
      Assert.failure(Result.filterOrFail(Result.succeed(1), (n) => n > 1, () => "a"), "a")
      Assert.failure(Result.filterOrFail(Result.fail(1), (n) => n > 0, () => "a"), 1)

      Assert.success(Result.succeed(1).pipe(Result.filterOrFail((n) => n > 0, () => "a")), 1)
      Assert.failure(Result.succeed(1).pipe(Result.filterOrFail((n) => n > 1, () => "a")), "a")
      Assert.failure(Result.fail(1).pipe(Result.filterOrFail((n) => n > 0, () => "a")), 1)
    })
  })

  describe("Equivalence", () => {
    it("makeEquivalence compares successes and failures by channel", () => {
      const isEquivalent = Result.makeEquivalence(
        Equivalence.strictEqual<number>(),
        Equivalence.strictEqual<string>()
      )
      Assert.isTrue(isEquivalent(Result.succeed(1), Result.succeed(1)))
      Assert.isFalse(isEquivalent(Result.succeed(1), Result.succeed(2)))
      Assert.isFalse(isEquivalent(Result.succeed(1), Result.fail("foo")))
      Assert.isTrue(isEquivalent(Result.fail("foo"), Result.fail("foo")))
      Assert.isFalse(isEquivalent(Result.fail("foo"), Result.fail("bar")))
      Assert.isFalse(isEquivalent(Result.fail("foo"), Result.succeed(1)))
    })
  })

  describe("Sequencing", () => {
    it("flatMap", () => {
      const f = Result.flatMap(flow(Str.length, Result.succeed))
      Assert.success(pipe(Result.succeed("abc"), f), 3)
      Assert.failure(pipe(Result.fail("maError"), f), "maError")
      // data-first
      Assert.success(Result.flatMap(Result.succeed("abc"), flow(Str.length, Result.succeed)), 3)
      Assert.failure(Result.flatMap(Result.fail("maError"), flow(Str.length, Result.succeed)), "maError")
    })

    it("andThen replaces successes with Result or plain values", () => {
      Assert.success(pipe(Result.succeed(1), Result.andThen(() => Result.succeed(2))), 2)
      Assert.success(pipe(Result.succeed(1), Result.andThen(Result.succeed(2))), 2)
      Assert.success(pipe(Result.succeed(1), Result.andThen(2)), 2)
      Assert.success(pipe(Result.succeed(1), Result.andThen(() => 2)), 2)
      Assert.success(pipe(Result.succeed(1), Result.andThen((a) => a)), 1)
      Assert.success(Result.andThen(Result.succeed(1), () => Result.succeed(2)), 2)
      Assert.success(Result.andThen(Result.succeed(1), Result.succeed(2)), 2)
      Assert.success(Result.andThen(Result.succeed(1), () => 2), 2)
      Assert.success(Result.andThen(Result.succeed(1), 2), 2)
      Assert.success(Result.andThen(Result.succeed(1), (a) => a), 1)
    })

    it("all collects enumerable own symbol fields and propagates their failures", () => {
      const key = Symbol("key")

      Assert.success(Result.all(withIgnoredProperties({ a: Result.succeed(1), [key]: Result.succeed(2) })), {
        a: 1,
        [key]: 2
      })
      Assert.failure(
        Result.all(withIgnoredProperties({ a: Result.succeed(1), [key]: Result.fail("failure") })),
        "failure"
      )
    })

    it("all", () => {
      // tuples and arrays
      Assert.success(Result.all([]), [])
      Assert.success(Result.all([Result.succeed(1)]), [1])
      Assert.success(Result.all([Result.succeed(1), Result.succeed(true)]), [1, true])
      Assert.failure(Result.all([Result.succeed(1), Result.fail("e")]), "e")
      // structs and records
      Assert.success(Result.all({}), {})
      Assert.success(Result.all({ a: Result.succeed(1) }), { a: 1 })
      Assert.success(Result.all({ a: Result.succeed(1), b: Result.succeed(true) }), { a: 1, b: true })
      Assert.failure(Result.all({ a: Result.succeed(1), b: Result.fail("e") }), "e")
      // iterables
      const iterable = function*() {
        yield Result.succeed(1)
        yield Result.succeed(2)
        yield Result.succeed(3)
      }
      Assert.success(Result.all(iterable()), [1, 2, 3])

      const iterableWithFailure = function*() {
        yield Result.succeed(1)
        yield Result.fail("e")
        yield Result.succeed(3)
      }
      Assert.failure(Result.all(iterableWithFailure()), "e")
    })
  })

  describe("Error Handling", () => {
    it("orElse recovers failures and preserves successes", () => {
      Assert.success(pipe(Result.succeed(1), Result.orElse(() => Result.succeed(2))), 1)
      Assert.success(pipe(Result.succeed(1), Result.orElse(() => Result.fail("b"))), 1)
      Assert.success(pipe(Result.fail("a"), Result.orElse(() => Result.succeed(2))), 2)
      Assert.failure(pipe(Result.fail("a"), Result.orElse(() => Result.fail("b"))), "b")
      // data-first
      Assert.success(Result.orElse(Result.succeed(1), () => Result.succeed(2)), 1)
      Assert.success(Result.orElse(Result.fail("a"), () => Result.succeed(2)), 2)
      Assert.failure(Result.orElse(Result.fail("a"), () => Result.fail("b")), "b")
    })
  })

  describe("Do Notation", () => {
    it("Do", () => {
      Assert.success(Result.Do, {})
    })

    it("bindTo", () => {
      Assert.success(pipe(Result.succeed(1), Result.bindTo("a")), { a: 1 })
      Assert.failure(pipe(Result.fail("left"), Result.bindTo("a")), "left")

      Assert.success(pipe(Result.succeed(1), Result.bindTo("__proto__")), { ["__proto__"]: 1 })
    })

    it("bind", () => {
      Assert.success(pipe(Result.succeed(1), Result.bindTo("a"), Result.bind("b", ({ a }) => Result.succeed(a + 1))), {
        a: 1,
        b: 2
      })
      Assert.failure(
        pipe(Result.succeed(1), Result.bindTo("a"), Result.bind("b", () => Result.fail("left"))),
        "left"
      )
      Assert.failure(
        pipe(Result.fail("left"), Result.bindTo("a"), Result.bind("b", () => Result.succeed(2))),
        "left"
      )
      Assert.success(pipe(Result.Do, Result.bind("__proto__", () => Result.succeed(1))), { ["__proto__"]: 1 })
    })

    it("let", () => {
      Assert.success(pipe(Result.succeed(1), Result.bindTo("a"), Result.let("b", ({ a }) => a + 1)), { a: 1, b: 2 })
      Assert.failure(
        pipe(Result.fail("left"), Result.bindTo("a"), Result.let("b", () => 2)),
        "left"
      )
      Assert.success(pipe(Result.Do, Result.let("__proto__", () => 1)), { ["__proto__"]: 1 })
    })
  })

  describe("Generators", () => {
    it("gen", () => {
      const a = Result.gen(function*() {
        const x = yield* Result.succeed(1)
        const y = yield* Result.succeed(2)
        return x + y
      })
      const b = Result.gen(function*() {
        return 10
      })
      const c = Result.gen(function*() {
        yield* Result.succeed(1)
        yield* Result.succeed(2)
      })
      const d = Result.gen(function*() {
        yield* Result.succeed(1)
        return yield* Result.succeed(2)
      })
      const e = Result.gen(function*() {
        yield* Result.succeed(1)
        yield* Result.fail("err")
        return yield* Result.succeed(2)
      })
      const f = Result.gen(function*() {
        yield* Result.fail("err")
      })
      const g = Result.gen({ context: "testContext" as const }, function*() {
        return yield* Result.succeed(this.context)
      })

      Assert.success(a, 3)
      Assert.success(b, 10)
      Assert.success(c, undefined)
      Assert.success(d, 2)
      Assert.failure(e, "err")
      Assert.failure(f, "err")
      Assert.success(g, "testContext")
    })
  })

  describe("Transposing", () => {
    it("transposeOption", () => {
      Assert.success(Result.transposeOption(Option.some(Result.succeed(1))), Option.some(1))
      Assert.success(Result.transposeOption(Option.none()), Option.none())
      Assert.failure(Result.transposeOption(Option.some(Result.fail("e"))), "e")
    })

    it("transposeMapOption", () => {
      Assert.success(Result.transposeMapOption(Option.some(Result.succeed(1)), identity), Option.some(1))
      Assert.success(Result.transposeMapOption(Option.none(), identity), Option.none())
      Assert.failure(Result.transposeMapOption(Option.some(Result.fail("e")), identity), "e")
      // data-last
      Assert.success(pipe(Option.some(1), Result.transposeMapOption(Result.succeed)), Option.some(1))
      Assert.success(pipe(Option.none<number>(), Result.transposeMapOption(Result.succeed)), Option.none())
    })
  })
})
