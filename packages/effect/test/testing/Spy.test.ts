import { assert, describe, it } from "@effect/vitest"
import { Cause, Context, Effect, Exit, Fiber, Layer, Option, Result } from "effect"
import { Spy, TestClock } from "effect/testing"

class Store extends Context.Service<Store, {
  readonly load: (id: string) => Effect.Effect<string, string>
}>()("Store") {
  static readonly layerTest = Layer.sync(Store, () => ({
    load: Spy.effect((id: string) => id === "a" ? Effect.succeed(id) : Effect.fail(`busy ${id}`))
  }))
}

describe("Spy", () => {
  it("records arguments, returned values and thrown values", () => {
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

  it.effect("records one call and three runs when a returned Effect is retried twice", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.load("a")
      yield* store.load("b").pipe(Effect.retry({ times: 2 }), Effect.exit)

      assert.deepStrictEqual(Spy.args(store.load), [["a"], ["b"]])
      assert.deepStrictEqual(Spy.runs(store.load), [
        { args: ["a"], exit: Exit.succeed("a") },
        { args: ["b"], exit: Exit.fail("busy b") },
        { args: ["b"], exit: Exit.fail("busy b") },
        { args: ["b"], exit: Exit.fail("busy b") }
      ])
    }).pipe(Effect.provide(Store.layerTest)))

  it.effect("starts with an empty history in each layer build", () =>
    Effect.gen(function*() {
      const useStore = Effect.gen(function*() {
        const store = yield* Store
        yield* store.load("a")
        return Spy.runs(store.load).length
      }).pipe(Effect.provide(Store.layerTest, { local: true }))

      assert.strictEqual(yield* useStore, 1)
      assert.strictEqual(yield* useStore, 1)
    }))

  it.effect("records the exit of an interrupted run", () =>
    Effect.gen(function*() {
      const poll = Spy.effect(Effect.never)
      const fiber = yield* Effect.forkChild(poll)
      yield* Spy.awaitRuns(poll, 1)
      assert.deepStrictEqual(Spy.runs(poll), [{ args: [], exit: undefined }])

      yield* Fiber.interrupt(fiber)
      const exit = yield* Spy.awaitExit(poll, Exit.isFailure)
      assert.isTrue(Cause.hasInterruptsOnly(exit.cause))
    }))

  it.effect("waits for existing and future records", () =>
    Effect.gen(function*() {
      const notify = Spy.make((status: string) => status.length)
      const isReady = ([status]: readonly [string]) => status === "ready"
      const future = yield* Effect.forkChild(Spy.awaitCall(notify, isReady), { startImmediately: true })
      notify("starting")
      assert.isUndefined(future.pollUnsafe())
      notify("ready")

      const expected: Spy.Call<readonly [string], number> = { args: ["ready"], result: Result.succeed(5) }
      assert.deepStrictEqual(yield* Fiber.join(future), expected)
      assert.deepStrictEqual(yield* Spy.awaitCall(notify, isReady), expected)
    }))

  it.effect("resumes a waiter after the spied code has continued", () =>
    Effect.gen(function*() {
      const log: Array<string> = []
      const load = Spy.effect(() => Effect.sync(() => log.push("run")))
      yield* Spy.awaitRuns(load, 1).pipe(
        Effect.andThen(Effect.sync(() => log.push("waiter"))),
        Effect.forkChild({ startImmediately: true })
      )
      yield* load()
      log.push("caller")
      yield* Spy.awaitExit(load, Exit.isSuccess)

      assert.deepStrictEqual(log, ["run", "caller", "waiter"])
    }))

  it.effect("supports timeouts", () =>
    Effect.gen(function*() {
      const notify = Spy.make()
      const waiter = yield* Spy.awaitCalls(notify, 1).pipe(Effect.timeoutOption("1 second"), Effect.forkChild)
      yield* TestClock.adjust("1 second")
      assert.isTrue(Option.isNone(yield* Fiber.join(waiter)))
    }))

  it.effect("keeps pending waiters subscribed when the history is cleared", () =>
    Effect.gen(function*() {
      const notify = Spy.make<[n: number]>()
      const waiter = yield* Effect.forkChild(Spy.awaitCalls(notify, 2), { startImmediately: true })
      notify(1)
      Spy.clear(notify)
      notify(2)
      assert.isUndefined(waiter.pollUnsafe())
      notify(3)
      yield* Fiber.join(waiter)
      assert.deepStrictEqual(Spy.args(notify), [[2], [3]])
    }))

  it.effect("fails only the waiter when a predicate throws", () =>
    Effect.gen(function*() {
      const double = Spy.make((n: number) => n * 2)
      const waiter = yield* Effect.forkChild(
        Spy.awaitCall(double, () => {
          throw "bad predicate"
        }),
        { startImmediately: true }
      )
      assert.strictEqual(double(2), 4)
      assert.deepStrictEqual(yield* Fiber.await(waiter), Exit.die("bad predicate"))
    }))
})
