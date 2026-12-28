import { assert, describe, it } from "@effect/vitest"
import { Arbitrary, Effect, Schema } from "effect"
import { Guidance } from "effect/internal/arbitrary/guidance"
import { checkEvaluated } from "effect/internal/arbitrary/runner"

describe("Arbitrary replay", () => {
  it.effect("reads versioned recipes and legacy tuples without confusing number and string seeds", () =>
    Effect.gen(function*() {
      const gen = Arbitrary.schema(Schema.Array(Schema.Int))
      for (const seed of [123, "123", "🎲"]) {
        const original = yield* Arbitrary.checkEffect(gen, () => false, { seed, runs: 1, size: 20 })
        assert.strictEqual(original._tag, "Falsified")
        if (original._tag !== "Falsified") continue
        assert.isString(original.replay)
        if (original.replay === null) continue
        const recipe = JSON.parse(original.replay)
        assert.strictEqual(recipe.version, 1)
        assert.strictEqual(recipe.seed, seed)
        const legacy = JSON.stringify([
          typeof seed === "number" ? 0 : 1,
          String(seed),
          recipe.attempt,
          recipe.size,
          recipe.path,
          recipe.failureTag
        ])
        for (const replay of [legacy, original.replay]) {
          const result = yield* Arbitrary.checkEffect(gen, () => false, { replay })
          assert.deepStrictEqual(result, { ...original, replay })
        }
      }
    }))

  it.effect("keeps the counterexample when a check cannot issue a bounded token", () =>
    Effect.gen(function*() {
      const gen = Arbitrary.Constant(1)
      const check = (seed: number | string, size = 100000) =>
        Arbitrary.checkEffect(gen, () => false, { runs: 1, seed, size })
      const empty = yield* check("")
      assert.strictEqual(empty._tag, "Falsified")
      if (empty._tag !== "Falsified") return
      assert.isString(empty.replay)
      if (empty.replay === null) return
      const bytes = 65536 - empty.replay.length
      const seed = "🎲".repeat(Math.floor(bytes / 4)) + "x".repeat(bytes % 4)
      const atLimit = yield* check(seed)
      assert.strictEqual(atLimit._tag, "Falsified")
      if (atLimit._tag !== "Falsified") return
      assert.deepStrictEqual(yield* Arbitrary.checkEffect(gen, () => false, { replay: atLimit.replay }), atLimit)
      for (const result of [yield* check(seed + "x"), yield* check(0, 100001), yield* check(NaN)]) {
        assert.strictEqual(result._tag, "Falsified")
        if (result._tag !== "Falsified") continue
        assert.strictEqual(result.shrunkInput, 1)
        assert.isNull(result.replay)
        assert.include(Arbitrary.formatCheckFailure(result)!, "Replay unavailable")
        assert.deepStrictEqual(yield* Arbitrary.checkEffect(gen, () => true, { replay: result.replay }), {
          _tag: "ReplayMismatch",
          reason: "InvalidReplay"
        })
      }
    }))

  it.effect("counts discarded siblings through the last accepted shrink", () =>
    Effect.gen(function*() {
      for (const pulls of [100000, 100001]) {
        const gen = Arbitrary.filter(
          Arbitrary.schema(Schema.Literals(["large", "small", "skip"]), {
            shrink: (value) => value === "large" ? [...Array<"skip">(pulls - 1).fill("skip"), "small"] as const : []
          }),
          (value) => value !== "skip"
        )
        const result = yield* Arbitrary.checkEffect(gen, () => false, { seed: 0, runs: 1, maxShrinks: pulls })
        assert.strictEqual(result._tag, "Falsified")
        if (result._tag !== "Falsified") continue
        assert.strictEqual(result.shrunkInput, "small")
        assert.strictEqual(result.shrinks, 1)
        if (pulls === 100001) assert.isNull(result.replay)
        else assert.deepStrictEqual(yield* Arbitrary.checkEffect(gen, () => false, { replay: result.replay }), result)
      }
    }), { timeout: 20000 })

  it.effect("keeps the final value beyond the replay depth limit", () =>
    Effect.gen(function*() {
      const gen = Arbitrary.schema(Schema.Int, { shrink: (n) => [n + 1] })
      for (const maxShrinks of [4096, 4097]) {
        const result = yield* Arbitrary.checkEffect(gen, () => false, { seed: 0, runs: 1, maxShrinks })
        assert.strictEqual(result._tag, "Falsified")
        if (result._tag !== "Falsified") continue
        assert.strictEqual(result.shrunkInput, result.initialInput + maxShrinks)
        if (maxShrinks === 4097) assert.isNull(result.replay)
        else assert.deepStrictEqual(yield* Arbitrary.checkEffect(gen, () => false, { replay: result.replay }), result)
      }
    }))

  it.effect("replays a guided failure and its shrink path without the corpus", () =>
    Effect.gen(function*() {
      const gen = Arbitrary.schema(Schema.Int)
      const guide = new Guidance({ strategy: "choices" }, String, () => false)
      let first: number | undefined
      const result = yield* checkEvaluated<number, never, never>(
        gen,
        (value) => {
          first ??= value
          guide.signals.add("first")
          return Effect.succeed(value === first ? { _tag: "Passed" } as const : { _tag: "ReturnedFalse" } as const)
        },
        { seed: 0, runs: 20 },
        undefined,
        guide
      )
      assert.strictEqual(result._tag, "Falsified")
      if (result._tag !== "Falsified") return
      assert.isString(result.replay)
      if (result.replay === null) return
      assert.strictEqual(JSON.parse(result.replay).version, 2)
      assert.isAbove(result.shrinks, 0)
      const again = yield* Arbitrary.checkEffect(gen, (value) => value === first, { replay: result.replay })
      assert.deepStrictEqual(again, { ...result, runs: 1, discards: 0 })
    }))

  it.effect("does not let an oversized corpus export change guided generation", () =>
    Effect.gen(function*() {
      const guide = new Guidance({ strategy: "choices", onCorpus: () => {} }, String, () => false)
      yield* checkEvaluated<number, never, never>(
        Arbitrary.schema(Schema.Int),
        () => {
          guide.signals.add("first")
          return Effect.succeed({ _tag: "Passed" } as const)
        },
        { seed: "x".repeat(65536), runs: 2 },
        undefined,
        guide
      )
      assert.strictEqual(guide.mutations, 1)
      assert.deepStrictEqual(guide.exported, [])
    }))

  it.effect("rejects malformed, incompatible and costly recipes before evaluating the property", () =>
    Effect.gen(function*() {
      const tuple = (path: unknown) => JSON.stringify([0, "0", 0, 1, path, "ReturnedFalse"])
      const mutated = (choices: unknown, version = 2) =>
        JSON.stringify({ version, seed: 0, attempt: 0, size: 1, path: [], failureTag: "ReturnedFalse", choices })
      let evaluated = 0
      for (
        const [replay, reason] of [
          ["{", "InvalidReplay"],
          ["null", "InvalidReplay"],
          ["{\"version\":4}", "UnsupportedVersion"],
          ["{\"version\":3}", "UnsupportedVersion"],
          ["{\"version\":2}", "InvalidReplay"],
          ["[0,\"NaN\",0,1,[],\"ReturnedFalse\"]", "InvalidReplay"],
          ["[0,\"0\",-1,1,[],\"ReturnedFalse\"]", "InvalidReplay"],
          ["[0,\"0\",0,100001,[],\"ReturnedFalse\"]", "ReplayLimit"],
          [mutated([1], 1), "InvalidReplay"],
          [mutated([]), "InvalidReplay"],
          [mutated([0.1]), "InvalidReplay"],
          [mutated([-1]), "InvalidReplay"],
          [mutated([4294967296]), "InvalidReplay"],
          [mutated(Array(1025).fill(0)), "ReplayLimit"],
          [tuple([0.5]), "InvalidReplay"],
          [tuple([[1]]), "InvalidReplay"],
          [tuple(Array(4097).fill(0)), "ReplayLimit"],
          [tuple([50000, 50000]), "ReplayLimit"],
          ["a".repeat(65537), "ReplayLimit"]
        ] as const
      ) {
        const result = yield* Arbitrary.checkEffect(Arbitrary.Constant(1), () => {
          evaluated++
          return false
        }, { replay })
        assert.deepStrictEqual(result, { _tag: "ReplayMismatch", reason })
      }
      assert.strictEqual(evaluated, 0)
      const replay = mutated(Array(1024).fill(0))
      const accepted = yield* Arbitrary.checkEffect(Arbitrary.Constant(1), () => false, { replay })
      assert.strictEqual(accepted._tag, "Falsified")
      if (accepted._tag === "Falsified") assert.strictEqual(accepted.replay, replay)
    }))
})
