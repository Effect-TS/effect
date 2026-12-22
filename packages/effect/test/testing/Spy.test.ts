import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit, Fiber, Option, Result } from "effect"
import { Spy, TestClock } from "effect/testing"

describe("Spy", () => {
  it("records calls, return values, and thrown errors", () => {
    const error = new Error("negative")
    const counter = {
      total: 1,
      add: Spy.make(function(this: { total: number }, n: number) {
        if (n < 0) throw error
        return this.total + n
      })
    }

    assert.strictEqual(counter.add(2), 3)
    assert.throws(() => counter.add(-1), error)
    assert.deepStrictEqual(Spy.calls(counter.add), [
      { args: [2], result: Result.succeed(3) },
      { args: [-1], result: Result.fail(error) }
    ])
  })

  it.effect("records one call and three runs on retry, plus interrupted exits", () =>
    Effect.gen(function*() {
      const load = Spy.effect((id: string): Effect.Effect<string, string> =>
        id === "a" ? Effect.succeed(id) : Effect.fail(`busy ${id}`)
      )
      yield* load("a")
      yield* load("b").pipe(Effect.retry({ times: 2 }), Effect.exit)

      assert.deepStrictEqual(Spy.args(load), [["a"], ["b"]])
      assert.deepStrictEqual(Spy.runs(load), [
        { args: ["a"], exit: Exit.succeed("a") },
        { args: ["b"], exit: Exit.fail("busy b") },
        { args: ["b"], exit: Exit.fail("busy b") },
        { args: ["b"], exit: Exit.fail("busy b") }
      ])

      const poll = Spy.effect(Effect.never)
      const fiber = yield* Effect.forkChild(poll)
      yield* Spy.awaitRuns(poll, 1)
      assert.deepStrictEqual(Spy.runs(poll), [{ args: [], exit: undefined }])

      yield* Fiber.interrupt(fiber)
      const exit = yield* Spy.awaitExit(poll, Exit.isFailure)
      assert.isTrue(Cause.hasInterruptsOnly(exit.cause))
    }))

  it.effect("waits on existing and future records, survives clear, and times out", () =>
    Effect.gen(function*() {
      const notify = Spy.make((status: string) => status.length)
      const isReady = ([status]: readonly [string]) => status === "ready"
      const match = yield* Effect.forkChild(Spy.awaitCall(notify, isReady), { startImmediately: true })
      const two = yield* Effect.forkChild(Spy.awaitCalls(notify, 2), { startImmediately: true })
      const timedOut = yield* Spy.awaitCalls(notify, 3).pipe(
        Effect.timeoutOption("1 second"),
        Effect.forkChild({ startImmediately: true })
      )

      notify("starting")
      Spy.clear(notify)
      notify("waiting")
      yield* Effect.yieldNow
      assert.isUndefined(match.pollUnsafe())
      assert.isUndefined(two.pollUnsafe())
      notify("ready")

      const expected: Spy.Call<readonly [string], number> = { args: ["ready"], result: Result.succeed(5) }
      assert.deepStrictEqual(yield* Fiber.join(match), expected)
      assert.deepStrictEqual(yield* Spy.awaitCall(notify, isReady), expected)
      yield* Fiber.join(two)
      assert.deepStrictEqual(Spy.args(notify), [["waiting"], ["ready"]])

      yield* TestClock.adjust("1 second")
      assert.isTrue(Option.isNone(yield* Fiber.join(timedOut)))
    }))

  it.effect("yields before resuming waiters and isolates throwing predicates", () =>
    Effect.gen(function*() {
      const log: Array<string> = []
      const load = Spy.effect(() => Effect.sync(() => log.push("run")))
      const waiter = yield* Spy.awaitRuns(load, 1).pipe(
        Effect.andThen(Effect.sync(() => log.push("waiter"))),
        Effect.forkChild({ startImmediately: true })
      )
      yield* load()
      log.push("caller")
      yield* Fiber.join(waiter)
      assert.deepStrictEqual(log, ["run", "caller", "waiter"])

      const double = Spy.make((n: number) => n * 2)
      const bad = yield* Effect.forkChild(
        Spy.awaitCall(double, () => {
          throw "bad"
        }),
        { startImmediately: true }
      )
      assert.strictEqual(double(2), 4)
      assert.deepStrictEqual(yield* Fiber.await(bad), Exit.die("bad"))
    }))
})
