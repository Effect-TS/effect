import { describe, it } from "@effect/vitest"
import { Cause, Equal, Hash, Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Assert } from "effect/testing"
import { withIgnoredProperties } from "../utils/structFields.ts"

describe("AsyncResult", () => {
  it("waiting dispatches with optional options", () => {
    const result = AsyncResult.success(1)

    Assert.strictEquals(AsyncResult.waiting(result).waiting, true)
    Assert.strictEquals(AsyncResult.waiting(result, { touch: false }).waiting, true)
    Assert.strictEquals(AsyncResult.waiting()(result).waiting, true)
    Assert.strictEquals(AsyncResult.waiting({ touch: false })(result).waiting, true)
  })

  it("is not equal to an unrelated Equal value with the same tag and hash", () => {
    const result = AsyncResult.initial()
    const lookalike = {
      _tag: "Initial",
      waiting: false,
      [Equal.symbol]: () => false,
      [Hash.symbol]: () => Hash.hash(result)
    }

    Assert.isFalse(Equal.equals(result, lookalike))
  })

  describe("all", () => {
    const cause = Cause.fail("offline")
    const refetchFailed = AsyncResult.failure<number, string>(cause, {
      previousSuccess: Option.some(AsyncResult.success(1)),
      waiting: true
    })

    it("collects enumerable symbol values and ignores hidden or inherited fields", () => {
      const key = Symbol("value")
      const result = AsyncResult.all(withIgnoredProperties({
        a: "plain",
        [key]: AsyncResult.success(1, { waiting: true })
      }))

      Assert.some(AsyncResult.value(result), { a: "plain", [key]: 1 })
      Assert.isTrue(result.waiting)
    })

    it("preserves initial results in symbol fields", () => {
      const key = Symbol("value")
      const initial = AsyncResult.initial()

      Assert.strictEquals(AsyncResult.all({ a: AsyncResult.success(1), [key]: initial }), initial)
    })

    it("rebuilds a failed input's previous success in the combined record shape", () => {
      const key = Symbol("failed")
      const later = Symbol("later")
      const result = AsyncResult.all(withIgnoredProperties({
        b: AsyncResult.success("x"),
        c: 2,
        [key]: refetchFailed,
        [later]: AsyncResult.failure(Cause.fail("later"), { previousSuccess: Option.some(AsyncResult.success(3)) })
      }))

      Assert.equals(AsyncResult.isFailure(result) && result.cause, cause)
      Assert.isTrue(result.waiting)
      Assert.some(AsyncResult.value(result), { b: "x", c: 2, [key]: 1, [later]: 3 })
    })

    it("rebuilds a failed input's previous success in the combined tuple shape", () => {
      const result = AsyncResult.all([AsyncResult.success("x"), refetchFailed])

      Assert.some(AsyncResult.value(result), ["x", 1])
    })

    it("drops the previous success when another input has no value", () => {
      const result = AsyncResult.all({ a: refetchFailed, b: AsyncResult.initial() })

      Assert.equals(AsyncResult.isFailure(result) && result.cause, cause)
      Assert.strictEquals(result.waiting, true)
      Assert.isNone(AsyncResult.value(result))
    })
  })

  describe("builder", () => {
    it("onDefect handles defects", () => {
      const defect = new Error("boom")
      const result = AsyncResult.failure<number, string>(Cause.die(defect))

      const handled = AsyncResult.builder(result)
        .onDefect((received) => received)
        .orElse(() => null)

      Assert.strictEquals(handled, defect)
    })

    it("onDefect does not handle typed errors", () => {
      const handled = AsyncResult.builder(AsyncResult.fail("error"))
        .onDefect(() => "defect")
        .orElse(() => "fallback")

      Assert.equals(handled, "fallback")
    })

    it("exhaustive returns output when typed errors are handled", () => {
      const handled = AsyncResult.builder(
        AsyncResult.fail<{ readonly _tag: "NotFoundError"; readonly resource: string }>({
          _tag: "NotFoundError",
          resource: "user"
        })
      )
        .onErrorTag("NotFoundError", (error) => `missing:${error.resource}`)
        .onDefect(() => "failure")
        .onInterrupt(() => "interrupt")
        .exhaustive()

      Assert.equals(handled, "missing:user")
    })
  })
})
