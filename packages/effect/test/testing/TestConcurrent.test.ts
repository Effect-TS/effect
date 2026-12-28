import { assert, describe, it } from "@effect/vitest"
import { Clock, Effect } from "effect"
import { TestConcurrent } from "effect/testing"

const result = (value: number) => ({ _tag: "Success", value } as const)
const spec = {
  initial: 0,
  step: (state: number, add: number) => ({ state: state + add, result: result(state + add) })
}
type Op = TestConcurrent.Operation<number, number>
const op = (id: number, start: number, end: number, value: number): Op => ({
  id,
  actor: id,
  input: 1,
  start,
  end,
  result: result(value)
})

// Enumerate complete permutations first, independently of the oracle's prefix search.
const permutations = <A>(xs: ReadonlyArray<A>): Array<Array<A>> =>
  xs.length === 0 ?
    [[]] :
    xs.flatMap((x, i) => permutations(xs.filter((_, j) => i !== j)).map((rest) => [x, ...rest]))

describe("linearizability", () => {
  it("agrees with exhaustive permutations for every three-call interval pattern and response triple", () => {
    const orders = permutations([0, 1, 2])
    let checked = 0
    for (const events of permutations([0, 1, 2, 3, 4, 5])) {
      const positions = [0, 1, 2].map((i) => [events.indexOf(2 * i), events.indexOf(2 * i + 1)])
      if (positions.some(([start, end]) => start > end)) continue
      for (let r = 0; r < 27; r++) {
        const calls = positions.map(([start, end], i) => op(i, start, end, Math.floor(r / (3 ** i)) % 3 + 1))
        const valid = orders.filter((order) =>
          order.every((i, index) =>
            calls[i].result?._tag === "Success" && calls[i].result.value === index + 1 &&
            order.slice(index + 1).every((j) => calls[i].start < calls[j].end!)
          )
        )
        const answer = TestConcurrent.linearize(calls, spec)
        if (answer._tag === "Linearizable") assert.deepInclude(valid, answer.order)
        else {
          assert.strictEqual(answer._tag, "NonLinearizable")
          assert.lengthOf(valid, 0)
        }
        checked++
      }
    }
    assert.strictEqual(checked, 2430)
  })
  it("rejects malformed and incomplete observations and refuses to guess beyond bounds", () => {
    const a = op(0, 0, 3, 2)
    const b = op(1, 1, 2, 1)
    for (
      const [history, reason] of [
        [[a, { ...b, actor: 0 }], "InvalidHistory"],
        [[a, { ...b, end: undefined }], "Incomplete"],
        [[a, { ...b, id: 0 }], "InvalidHistory"],
        [[a, { ...b, end: 3 }], "InvalidHistory"]
      ] as const
    ) assert.deepEqual(TestConcurrent.linearize(history, spec), { _tag: "Inconclusive", reason, states: 0 })
    const calls = [a, b]
    for (const limits of [{ maxStates: 1 }, { timeLimitMs: 0 }, { maxOperations: 1 }]) {
      assert.strictEqual(TestConcurrent.linearize(calls, spec, limits)._tag, "Inconclusive")
    }
    assert.strictEqual(TestConcurrent.linearize(calls, { ...spec, step: () => undefined })._tag, "Inconclusive")
    assert.deepEqual(TestConcurrent.linearize(calls, spec), { _tag: "Linearizable", order: [1, 0], states: 3 })
  })
})

it.effect("drives sleeping invariants with the scenario clock and replays their advances", () =>
  Effect.gen(function*() {
    const run = (delay: number, replay?: TestConcurrent.Schedule) =>
      TestConcurrent.run({ actors: [[1]], choices: [] }, {
        initial: 0,
        step: (state) => ({ state, result: result(9) }),
        execute: () => Effect.andThen(Effect.sleep(7), Clock.currentTimeMillis),
        invariant: Effect.fnUntraced(function*(phase) {
          const now = yield* Clock.currentTimeMillis
          yield* Effect.sleep(phase === "setup" ? 2 : delay)
          return now === (phase === "setup" ? 0 : 9)
        })
      }, { replay })
    const first = yield* run(3)
    assert.strictEqual(first.verdict._tag, "Linearizable")
    assert.deepStrictEqual(first.schedule.steps.filter(([mask]) => !mask), [[0, 2], [0, 9], [0, 12]])
    assert.deepStrictEqual((yield* run(3, first.schedule)).verdict, first.verdict)
    assert.deepStrictEqual((yield* run(4, first.schedule)).verdict, { _tag: "Inconclusive", reason: "StaleSchedule" })
  }))
