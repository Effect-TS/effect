import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Exit, Fiber, Layer, Result, Schedule } from "effect"
import { Spy } from "effect/testing"

class Store extends Context.Service<Store, {
  readonly get: (key: string) => Effect.Effect<string>
  readonly check: (n: number) => Exit.Exit<number>
  readonly size: Effect.Effect<number>
  readonly name: string
}>()("Store") {
  static readonly layer = Layer.succeed(Store, {
    get: (key) => Effect.succeed(`value of ${key}`),
    check: (n) => Exit.succeed(n),
    size: Effect.succeed(1),
    name: "store"
  })
}

class Cache extends Context.Service<Cache, { readonly read: (key: string) => Effect.Effect<string> }>()("Cache") {
  static readonly layer = Layer.effect(
    Cache,
    Effect.map(Effect.service(Store), (store) => ({ read: (key: string) => store.get(key) }))
  )
}

describe("Spy", () => {
  it("records calls in order and takes snapshots of arguments", () => {
    const onChange = Spy.make<[value: number]>()
    const calls = Spy.calls(onChange)
    assert.isUndefined(onChange(1))
    const args = Spy.args(onChange)
    onChange(2)
    assert.deepStrictEqual(args, [[1]])
    assert.deepStrictEqual(Spy.args(onChange), [[1], [2]])
    assert.deepStrictEqual(calls.map((call) => call.result), [Result.succeed(undefined), Result.succeed(undefined)])
  })

  it("clears live calls and preserves snapshots and the implementation", () => {
    const double = Spy.make((n: number) => n * 2)
    const calls = Spy.calls(double)
    double(1)
    const args = Spy.args(double)
    Spy.clear(double)
    assert.lengthOf(calls, 0)
    assert.deepStrictEqual(args, [[1]])
    assert.strictEqual(double(2), 4)
    assert.deepStrictEqual(calls, [{ args: [2], result: Result.succeed(4) }])
  })

  it.effect("keeps cleared runs out of the live history when they finish", () =>
    Effect.gen(function*() {
      const wait = Spy.effect(Effect.never)
      const fiber = yield* Effect.forkChild(wait, { startImmediately: true })
      const runs = Spy.runs(wait)
      const run = runs[0]
      Spy.clear(wait)
      yield* Fiber.interrupt(fiber)
      assert.deepStrictEqual(run.exit, yield* Fiber.await(fiber))
      assert.lengthOf(runs, 0)
    }))

  it("preserves the receiver, name, members and return identity", () => {
    const named = Object.assign(function named(this: { n: number }, n: number) {
      this.n += n
      return this
    }, { label: "add" })
    const object = { n: 2, add: Spy.make(named) }
    assert.strictEqual(object.add(3), object)
    assert.strictEqual(object.n, 5)
    assert.strictEqual(object.add.name, "named")
    assert.strictEqual(object.add.label, "add")
    assert.isFalse(Spy.isSpy(named))
    assert.isTrue(Spy.isSpy(object.add))
    const result = Spy.calls(object.add)[0].result
    assert.isDefined(result)
    assert.isTrue(Result.isSuccess(result))
    assert.strictEqual(Result.getOrThrow(result), object)
  })

  it("records and rethrows the original error", () => {
    const boom = new Error("boom")
    const fail = Spy.make(() => {
      throw boom
    })
    assert.throws(fail, boom)
    const result = Spy.calls(fail)[0].result
    assert.isDefined(result)
    assert.deepStrictEqual(result, Result.fail(boom))
  })

  it("exposes an unfinished call during execution", () => {
    const self: () => number = Spy.make(() => {
      assert.isUndefined(Spy.calls(self)[0].result)
      return 1
    })
    self()
    assert.deepStrictEqual(Spy.calls(self)[0].result, Result.succeed(1))
  })

  it("rejects history reads on ordinary functions and Effects", () => {
    assert.throws(() => Spy.calls(Math.abs), TypeError)
    assert.throws(() => Spy.args(Math.abs), TypeError)
    assert.throws(() => Spy.runs(Effect.void), TypeError)
    assert.throws(() => Spy.clear(Math.abs), TypeError)
    assert.isFalse(Spy.isSpy(null))
  })

  it("calls methods on the original service and reads current data", () => {
    class Counter {
      #n = 0
      get count() {
        return this.#n
      }
      increment() {
        return ++this.#n
      }
    }
    const original = new Counter()
    const wrapped = Spy.wrap(original)
    const increment = wrapped.increment
    assert.strictEqual(wrapped.count, 0)
    assert.strictEqual(increment(), 1)
    assert.strictEqual(wrapped.count, 1)
    assert.strictEqual(increment, wrapped.increment)
    assert.isFalse(Spy.isSpy(original.increment))
    assert.lengthOf(Spy.calls(wrapped.increment), 1)
  })

  it.effect("preserves Effect members, callable Effects and returned Exits", () =>
    Effect.gen(function*() {
      const size = Effect.succeed(1)
      const exit = Exit.succeed(2)
      const wrapped = Spy.wrap({ size, Store, check: () => exit })
      assert.strictEqual(wrapped.size, size)
      assert.strictEqual(wrapped.Store, Store)
      assert.strictEqual(wrapped.check(), exit)
      assert.strictEqual(yield* exit, 2)
      assert.isFalse(Spy.isSpy(exit))
    }))

  it.effect("records one call and each retry of the same returned Effect", () =>
    Effect.gen(function*() {
      const attempt = Spy.effect(Effect.fail("busy"))
      const load = Spy.make(() => attempt)
      const returned = load()
      assert.strictEqual(returned, attempt)
      assert.isTrue(Spy.isSpy(attempt))
      const runs = Spy.runs(attempt)
      assert.lengthOf(runs, 0)
      assert.deepStrictEqual(yield* Effect.exit(Effect.retry(returned, Schedule.recurs(2))), Exit.fail("busy"))
      assert.lengthOf(Spy.calls(load), 1)
      assert.deepStrictEqual(runs.map((run) => run.exit), [Exit.fail("busy"), Exit.fail("busy"), Exit.fail("busy")])
    }))

  it.effect("keeps concurrent runs in start order when interrupted in reverse", () =>
    Effect.gen(function*() {
      const wait = Spy.effect(Effect.never)
      const first = yield* Effect.forkChild(wait, { startImmediately: true })
      const second = yield* Effect.forkChild(wait, { startImmediately: true })
      const runs = Spy.runs(wait)
      assert.lengthOf(runs, 2)
      yield* Fiber.interrupt(second)
      const exit = yield* Fiber.await(second)
      assert.isTrue(Exit.hasInterrupts(exit))
      assert.isUndefined(runs[0].exit)
      assert.deepStrictEqual(runs[1].exit, exit)
      yield* Fiber.interrupt(first)
      assert.deepStrictEqual(runs[0].exit, yield* Fiber.await(first))
    }))

  it.effect("records defects without changing the failure", () =>
    Effect.gen(function*() {
      const attempt = Spy.effect(Effect.die("boom"))
      const exit = yield* Effect.exit(attempt)
      assert.isTrue(Exit.hasDies(exit))
      assert.deepStrictEqual(Spy.runs(attempt)[0].exit, exit)
    }))

  it.effect("wraps an Exit as a plain Effect and records success", () =>
    Effect.gen(function*() {
      const spied = Spy.effect(Exit.succeed(1))
      assert.isFalse(Exit.isExit(spied))
      assert.strictEqual(yield* spied, 1)
      assert.deepStrictEqual(Spy.runs(spied)[0].exit, Exit.succeed(1))
    }))

  it.effect("records calls from dependent services afresh on each build", () =>
    Effect.gen(function*() {
      const layer = Cache.layer.pipe(Layer.provideMerge(Spy.layer(Store).pipe(Layer.provide(Store.layer))))
      const program = Effect.gen(function*() {
        assert.strictEqual(yield* (yield* Cache).read("a"), "value of a")
        return (yield* Store).get
      })
      const first = yield* Effect.provide(program, layer)
      const second = yield* Effect.provide(program, layer)
      assert.notStrictEqual(first, second)
      assert.deepStrictEqual(Spy.args(first), [["a"]])
      assert.deepStrictEqual(Spy.args(second), [["a"]])
    }))

  it.effect("observes Layer.mock implementations and leaves missing methods alone", () =>
    Effect.gen(function*() {
      const mock = Layer.mock(Store, { name: "mock", get: (key) => Effect.succeed(key) })
      const store = yield* Effect.provide(Effect.service(Store), Spy.layer(Store).pipe(Layer.provide(mock)))
      assert.strictEqual(yield* store.get("a"), "a")
      assert.deepStrictEqual(Spy.args(store.get), [["a"]])
      assert.isFalse(Spy.isSpy(store.check))
      assert.isTrue(Exit.hasDies(yield* Effect.exit(store.check(1))))
    }))
})
