import { assert, it } from "@effect/vitest"
import { Data, Effect, Schema } from "effect"
import { TestProperty } from "effect/testing"

class Bad extends Data.TaggedError("Bad")<{ readonly code: number }> {}

it.effect("replays a recipe and distinguishes typed failures without invoking accessors", () =>
  Effect.gen(function*() {
    const run = (error: Bad, replay?: string) =>
      Effect.flip(TestProperty.check([Schema.Literal(1)], () => Effect.fail(error), {
        name: "law",
        seed: 1,
        runs: 1,
        replay
      }))
    const first = yield* run(new Bad({ code: 1 }))
    assert.isDefined(first.check)
    if (first.result._tag !== "Falsified" || !first.result.replay) return assert.fail("missing replay")
    const same = yield* run(new Bad({ code: 1 }), first.result.replay)
    const changed = yield* run(new Bad({ code: 2 }), first.result.replay)
    assert.deepStrictEqual(same.check, first.check)
    assert.isDefined(changed.check)
    assert.notStrictEqual(changed.check?.fingerprint, first.check?.fingerprint)
    let reads = 0
    const unsafe = Object.defineProperty(new Bad({ code: 1 }), "code", {
      get() {
        return ++reads
      }
    })
    assert.isUndefined((yield* run(unsafe)).check)
    assert.strictEqual(reads, 0)
  }))
