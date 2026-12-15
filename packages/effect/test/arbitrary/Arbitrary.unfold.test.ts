import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Option, Schema } from "effect"

describe("Arbitrary.unfold", () => {
  it.effect("generates left to right, stops at a terminal state and honors minimum length at size zero", () =>
    Effect.gen(function*() {
      const countdown = Arbitrary.unfold({
        initial: () => 3,
        choose: (n) => n === 0 ? undefined : Arbitrary.Constant(1),
        step: (n, delta) => Option.some([n, n - delta] as const),
        minLength: 3
      })
      for (const size of [0, 30]) {
        const samples = yield* Arbitrary.sampleEffect(countdown, { count: 5, seed: 42, size })
        assert.deepStrictEqual(samples, Array.from({ length: 5 }, () => [3, 2, 1]))
      }
    }))

  it.effect("drops dependent steps after deletion and preserves independent suffixes on replay", () =>
    Effect.gen(function*() {
      const input = Arbitrary.unfold({
        initial: () => false,
        choose: (_, index) => Arbitrary.Constant(["open", "read", "fail"][index]),
        step: (open, action) =>
          action === "read" && !open ? Option.none() : Option.some([action, open || action === "open"] as const),
        maxLength: 3
      })
      const check = (steps: ReadonlyArray<string>) => {
        assert.isTrue(!steps.includes("read") || steps.includes("open"))
        return !steps.includes("fail")
      }
      const result = yield* Arbitrary.checkEffect(input, check, { seed: 4 })
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.deepStrictEqual(result.shrunkInput, ["fail"])
      const replay = yield* Arbitrary.checkEffect(input, check, { replay: result.replay })
      assert.deepStrictEqual(replay, { ...result, runs: 1, discards: 0 })
    }))

  it.effect("recomputes outputs and indexes after deleting decisions", () =>
    Effect.gen(function*() {
      const counter = Arbitrary.unfold({
        initial: () => 0,
        choose: (_, index) => Arbitrary.Constant(index),
        step: (n, original, index) => Option.some([{ original, n, index }, n + 1] as const)
      })
      const result = yield* Arbitrary.checkEffect(counter, (xs) => !xs.some(({ original }) => original === 3), {
        seed: 1
      })
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.deepStrictEqual(result.shrunkInput, [{ original: 3, n: 0, index: 0 }])
    }))

  it.effect("rebuilds dependent outputs after shrinking a decision and on replay", () =>
    Effect.gen(function*() {
      const first = Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })))
      const copy = Arbitrary.Constant(0)
      const pair = Arbitrary.unfold({
        initial: () => 0,
        choose: (_, index) => index === 0 ? first : copy,
        step: (previous, decision, index) => {
          const value = index === 0 ? decision : previous
          return Option.some([value, value] as const)
        },
        minLength: 2,
        maxLength: 2
      })
      const check = ([a, b]: Array<number>) => {
        assert.strictEqual(a, b)
        return a < 5
      }
      const result = yield* Arbitrary.checkEffect(pair, check, { seed: 7 })
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.isAbove(result.initialInput[0], 5)
      assert.deepStrictEqual(result.shrunkInput, [5, 5])
      const replay = yield* Arbitrary.checkEffect(pair, check, { replay: result.replay })
      assert.deepStrictEqual(replay, { ...result, runs: 1, discards: 0 })
    }))

  it.effect("retries earlier shrinks when simplifying a decision drops a later step", () =>
    Effect.gen(function*() {
      const bit = Arbitrary.schema(Schema.Literals([0, 1]), { shrink: (n) => n === 1 ? [0] as const : [] })
      const tail = Arbitrary.Constant(2)
      const input = Arbitrary.unfold({
        initial: () => 0,
        choose: (_, index) => index === 2 ? tail : bit,
        step: (previous, n) => n === 2 && previous === 0 ? Option.none() : Option.some([n, n] as const),
        minLength: 2,
        maxLength: 3
      })
      // The first bit can only shrink after the second bit shrinks and removes the tail.
      const check = (xs: Array<number>) => xs.length === 3 ? xs[0] === 0 : xs[1] !== 0
      const result = yield* Arbitrary.checkEffect(input, check, { seed: 19, size: 3, runs: 1 })
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.deepStrictEqual(result.initialInput, [1, 1, 2])
      assert.deepStrictEqual(result.shrunkInput, [0, 0])
      assert.deepStrictEqual(yield* Arbitrary.checkEffect(input, check, { replay: result.replay }), result)
    }))

  it.effect("rechecks dependent arguments even when length cannot shrink", () =>
    Effect.gen(function*() {
      const input = Arbitrary.unfold({
        initial: () => 0,
        choose: (_, index) =>
          index === 0
            ? Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 10 })), { shrink: () => [2] })
            : Arbitrary.Constant(4),
        step: (previous, n) => previous === 0 || n <= previous ? Option.some([n, n] as const) : Option.none(),
        minLength: 2,
        maxLength: 2
      })
      const result = yield* Arbitrary.checkEffect(input, () => false, { seed: 1 })
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.isAtLeast(result.shrunkInput[0], 4)
      assert.strictEqual(result.shrunkInput.length, 2)
    }))

  it.effect("stops at an earlier terminal state when a decision shrinks", () =>
    Effect.gen(function*() {
      const bit = Arbitrary.schema(Schema.Literals([0, 1]), { shrink: (n) => n === 1 ? [0] as const : [] })
      const tail = Arbitrary.Constant(2)
      const input = Arbitrary.unfold({
        initial: () => true,
        choose: (active, index) => !active ? undefined : index === 0 ? bit : tail,
        step: (_, n) => Option.some([n, n !== 0]),
        minLength: 1,
        maxLength: 3
      })
      const check = (xs: Array<number>) => {
        if (xs[0] === 0) assert.deepStrictEqual(xs, [0])
        return xs.length !== 3 && xs[0] !== 0
      }
      const result = yield* Arbitrary.checkEffect(input, check, { runs: 1, seed: 9, size: 3 })
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.deepStrictEqual(result.initialInput, [1, 2, 2])
      assert.deepStrictEqual(result.shrunkInput, [0])
      assert.deepStrictEqual(yield* Arbitrary.checkEffect(input, check, { replay: result.replay }), result)
    }))

  it.effect("keeps a valid prefix after 100 rejections at the next position", () =>
    Effect.gen(function*() {
      const input = Arbitrary.unfold({
        initial: () => 0,
        choose: () => Arbitrary.Constant(1),
        step: (n, delta) => n === 0 ? Option.some([delta, n + delta]) : Option.none(),
        minLength: 1,
        maxLength: 2
      })
      const samples = yield* Arbitrary.sampleEffect(input, { seed: 9, size: 2, count: 10, maxDiscards: 0 })
      assert.deepStrictEqual(samples, Array.from({ length: 10 }, () => [1]))
    }))

  it.effect("reports the longest valid prefix when the minimum is unreachable", () =>
    Effect.gen(function*() {
      const input = Arbitrary.unfold({
        initial: () => 0,
        choose: (n) => n === 0 ? Arbitrary.schema(Schema.Boolean) : Arbitrary.Constant(false),
        step: (n, extend) => n < 2 ? Option.some([extend, extend ? 1 : 2] as const) : Option.none(),
        minLength: 3
      })
      const result = yield* Arbitrary.checkEffect(input, () => true, { maxDiscards: 8, seed: 42 })
      assert.strictEqual(result._tag, "Exhausted")
      if (result._tag !== "Exhausted") return
      assert.deepStrictEqual(result.diagnostics, [
        { _tag: "InsufficientLength", path: [], minimum: 3, length: 2 }
      ])
      assert.include(Arbitrary.formatCheckFailure(result)!, "2 element(s) before the minimum of 3")
    }))

  it.effect("propagates a nested discard without retrying the inner sequence", () =>
    Effect.gen(function*() {
      let draws = 0
      const inner = Arbitrary.unfold({
        initial: () => 0,
        choose: () => Arbitrary.Constant(0),
        step: () => {
          draws++
          return Option.none()
        },
        minLength: 1
      })
      const outer = Arbitrary.unfold({
        initial: () => 0,
        choose: () => inner,
        step: (n, inner) => Option.some([inner, n] as const),
        minLength: 1
      })
      const result = yield* Arbitrary.checkEffect(outer, () => true, { maxDiscards: 0, seed: 42 })
      assert.strictEqual(result._tag, "Exhausted")
      assert.strictEqual(draws, 100)
    }))

  it("rejects inconsistent length bounds", () => {
    assert.throws(() =>
      Arbitrary.unfold({
        initial: () => 0,
        choose: () => Arbitrary.Constant(0),
        step: (state, n) => Option.some([n, state] as const),
        minLength: 2,
        maxLength: 1
      }), RangeError)
  })
})
