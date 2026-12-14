import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Schema } from "effect"

describe("Arbitrary.unfold", () => {
  it.effect("generates left to right, stops at a terminal state and honors minimum length at size zero", () =>
    Effect.gen(function*() {
      const countdown = Arbitrary.unfold({
        initial: () => 3,
        generate: (n) => n === 0 ? undefined : Arbitrary.Constant(n),
        next: (n) => n - 1,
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
        generate: (_, index) => Arbitrary.Constant(["open", "read", "fail"][index]),
        next: (open, step) => open || step === "open",
        requires: (open, step) => step !== "read" || open,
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

  it.effect("rechecks dependent arguments even when length cannot shrink", () =>
    Effect.gen(function*() {
      const input = Arbitrary.unfold({
        initial: () => 0,
        generate: (_, index) =>
          index === 0
            ? Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 10 })), { shrink: () => [2] })
            : Arbitrary.Constant(4),
        next: (_, n) => n,
        requires: (previous, n) => previous === 0 || n <= previous,
        minLength: 2,
        maxLength: 2
      })
      const result = yield* Arbitrary.checkEffect(input, () => false, { seed: 1 })
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.isAtLeast(result.shrunkInput[0], 4)
      assert.strictEqual(result.shrunkInput.length, 2)
    }))

  it.effect("reports the longest valid prefix when the minimum is unreachable", () =>
    Effect.gen(function*() {
      const input = Arbitrary.unfold({
        initial: () => 0,
        generate: (n) => n === 0 ? Arbitrary.schema(Schema.Boolean) : Arbitrary.Constant(false),
        requires: (n) => n < 2,
        next: (_, extend) => extend ? 1 : 2,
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
        generate: () => Arbitrary.Constant(0),
        requires: () => {
          draws++
          return false
        },
        next: (n) => n,
        minLength: 1
      })
      const outer = Arbitrary.unfold({
        initial: () => 0,
        generate: () => inner,
        next: (n) => n,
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
        generate: () => Arbitrary.Constant(0),
        next: (state) => state,
        minLength: 2,
        maxLength: 1
      }), RangeError)
  })
})
