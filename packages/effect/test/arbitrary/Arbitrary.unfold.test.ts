import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Option, Schema } from "effect"

describe("Arbitrary.unfold", () => {
  it.effect("generates left to right, stops at terminal states, and honors length bounds", () =>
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
      assert.throws(() =>
        Arbitrary.unfold({
          initial: () => 0,
          choose: () => Arbitrary.Constant(0),
          step: (state, n) => Option.some([n, state] as const),
          minLength: 2,
          maxLength: 1
        }), RangeError)
    }))

  it.effect("drops dependent steps after deletion, recomputes emitted indexes, and preserves independent suffixes on replay", () =>
    Effect.gen(function*() {
      const input = Arbitrary.unfold({
        initial: () => false,
        choose: (_, index) => Arbitrary.Constant(["open", "read", "fail"][index]),
        step: (open, action, index) =>
          action === "read" && !open
            ? Option.none()
            : Option.some([[action, index] as const, open || action === "open"] as const),
        maxLength: 3
      })
      const check = (steps: ReadonlyArray<readonly [string, number]>) => {
        const actions = steps.map(([action]) => action)
        assert.isTrue(!actions.includes("read") || actions.includes("open"))
        return !actions.includes("fail")
      }
      const result = yield* Arbitrary.checkEffect(input, check, { seed: 4 })
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.deepStrictEqual(result.shrunkInput, [["fail", 0]])
      const replay = yield* Arbitrary.checkEffect(input, check, { replay: result.replay })
      assert.deepStrictEqual(replay, { ...result, runs: 1, discards: 0 })
    }))

  it.effect("rebuilds dependent outputs after shrinking a decision, rejects shrinks below minLength, and replays", () =>
    Effect.gen(function*() {
      const first = Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })))
      const copy = Arbitrary.Constant(0)
      const pair = Arbitrary.unfold({
        initial: () => 0,
        choose: (_, index) => index === 0 ? first : copy,
        step: (previous, decision, index) => {
          if (index === 0) return Option.some([decision, decision] as const)
          return previous >= 4 ? Option.some([previous, previous] as const) : Option.none()
        },
        minLength: 2,
        maxLength: 2
      })
      const check = ([a, b]: Array<number>) => {
        assert.strictEqual(a, b)
        return false
      }
      const result = yield* Arbitrary.checkEffect(pair, check, { seed: 7 })
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.isAbove(result.initialInput[0], 4)
      assert.deepStrictEqual(result.shrunkInput, [4, 4])
      const replay = yield* Arbitrary.checkEffect(pair, check, { replay: result.replay })
      assert.deepStrictEqual(replay, { ...result, runs: 1, discards: 0 })
    }))

  const bit = Arbitrary.schema(Schema.Literals([0, 1]), { shrink: (n) => n === 1 ? [0] as const : [] })
  const tail = Arbitrary.Constant(2)

  it.effect("retries earlier shrinks when simplifying a decision drops a later step", () =>
    Effect.gen(function*() {
      const input = Arbitrary.unfold({
        initial: () => 0,
        choose: (_, index) => index === 2 ? tail : bit,
        step: (previous, n) => n === 2 && previous === 0 ? Option.none() : Option.some([n, n] as const),
        minLength: 2,
        maxLength: 3
      })
      const check = (xs: Array<number>) => xs.length === 3 ? xs[0] === 0 : xs[1] !== 0
      const result = yield* Arbitrary.checkEffect(input, check, { seed: 19, size: 3, runs: 1 })
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.deepStrictEqual(result.initialInput, [1, 1, 2])
      assert.deepStrictEqual(result.shrunkInput, [0, 0])
      assert.deepStrictEqual(yield* Arbitrary.checkEffect(input, check, { replay: result.replay }), result)
    }))

  it.effect("stops at an earlier terminal state when a decision shrinks", () =>
    Effect.gen(function*() {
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

  it.effect("keeps a valid prefix after 100 rejections and propagates child discards without retrying", () =>
    Effect.gen(function*() {
      const capped = Arbitrary.unfold({
        initial: () => 0,
        choose: () => Arbitrary.Constant(1),
        step: (n, delta) => n === 0 ? Option.some([delta, n + delta]) : Option.none(),
        minLength: 1,
        maxLength: 2
      })
      const samples = yield* Arbitrary.sampleEffect(capped, { seed: 9, size: 2, count: 5, maxDiscards: 0 })
      assert.deepStrictEqual(samples, Array.from({ length: 5 }, () => [1]))

      let draws = 0
      const discarding = Arbitrary.Constant(0).pipe(
        Arbitrary.filter(() => {
          draws++
          return false
        })
      )
      const outer = Arbitrary.unfold({
        initial: () => 0,
        choose: () => discarding,
        step: (n, item) => Option.some([item, n] as const),
        minLength: 1
      })
      const result = yield* Arbitrary.checkEffect(outer, () => true, { maxDiscards: 0, seed: 42 })
      assert.strictEqual(result._tag, "Exhausted")
      assert.strictEqual(draws, 1)
    }))

  it.effect("retries a rejected decision 100 times at the same index", () =>
    Effect.gen(function*() {
      let rejected = 0
      const input = Arbitrary.unfold({
        initial: () => 0,
        choose: (_, index) => index === 0 ? Arbitrary.Constant(1) : Arbitrary.Constant(2),
        step: (state, value, index) => {
          if (index === 1) {
            rejected++
            return Option.none()
          }
          return Option.some([value, state] as const)
        },
        minLength: 2,
        maxLength: 2
      })
      const result = yield* Arbitrary.checkEffect(input, () => true, { maxDiscards: 0, seed: 42 })
      assert.strictEqual(result._tag, "Exhausted")
      assert.strictEqual(rejected, 100)
    }))
})
