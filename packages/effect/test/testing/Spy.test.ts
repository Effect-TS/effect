import { assert, describe, it } from "@effect/vitest"
import { Cause, Context, Effect, Exit, Fiber, Layer, Option, pipe, Result, Schedule, Scheduler } from "effect"
import { Spy, TestClock } from "effect/testing"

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

  it.effect("protects argument tuples from observers and retains argument identity", () =>
    Effect.gen(function*() {
      const input = { value: 1 }
      const read = Spy.make((item: typeof input) => item)
      const waiter = yield* Effect.forkChild(
        Spy.awaitCall(read, (args) => {
          Reflect.set(args, 0, { value: 2 })
          return true
        }),
        { startImmediately: true }
      )
      assert.strictEqual(read(input), input)
      const call = yield* Fiber.join(waiter)
      assert.isFalse(Reflect.set(Spy.args(read)[0], 0, { value: 3 }))
      assert.strictEqual(call.args[0], input)
      assert.strictEqual(Spy.calls(read)[0].args[0], input)
      assert.isFalse(Object.isFrozen(input))
    }))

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

  it.effect("matches existing calls in order and checks new calls only once", () =>
    Effect.gen(function*() {
      const send = Spy.make<[string]>()
      send("first")
      send("second")
      yield* Spy.awaitCalls(send, 2)
      assert.strictEqual(yield* Spy.awaitCall(send, () => true), Spy.calls(send)[0])
      const matches = Spy.make(([message]: readonly [string]) => message === "ready")
      const waiter = yield* Effect.forkChild(Spy.awaitCall(send, matches), { startImmediately: true })
      send("busy")
      assert.isUndefined(waiter.pollUnsafe())
      send("ready")
      send("later")
      assert.strictEqual(yield* Fiber.join(waiter), Spy.calls(send)[3])
      assert.deepStrictEqual(Spy.args(matches), [[["first"]], [["second"]], [["busy"]], [["ready"]]])
    }))

  it.effect("keeps concurrent waiters across clear and restarts the count", () =>
    Effect.gen(function*() {
      const send = Spy.make<[number]>()
      send(1)
      const count = yield* Effect.forkChild(Spy.awaitCalls(send, 2), { startImmediately: true })
      const match = Spy.awaitCall(send, ([n]) => n === 3)
      const first = yield* Effect.forkChild(match, { startImmediately: true })
      const second = yield* Effect.forkChild(match, { startImmediately: true })
      Spy.clear(send)
      send(2)
      assert.isUndefined(count.pollUnsafe())
      send(3)
      yield* Fiber.join(count)
      assert.strictEqual(yield* Fiber.join(first), Spy.calls(send)[1])
      assert.strictEqual(yield* Fiber.join(second), Spy.calls(send)[1])
    }))

  it.effect("composes pipeable waits with timeout and releases the listener", () =>
    Effect.gen(function*() {
      const send = Spy.make<[string]>()
      const ready = Spy.make(([status]: readonly [string]) => status === "ready")
      const wait = pipe(send, Spy.awaitCall(ready), Effect.timeoutOption("1 second"))
      const fiber = yield* Effect.forkChild(wait, { startImmediately: true })
      send("starting")
      yield* TestClock.adjust("1 second")
      assert.isTrue(Option.isNone(yield* Fiber.join(fiber)))
      send("ready")
      yield* pipe(send, Spy.awaitCalls(2))
      assert.lengthOf(Spy.calls(ready), 1)
      assert.isTrue(Option.isSome(yield* wait))
    }))

  it.effect("removes interrupted waiters", () =>
    Effect.gen(function*() {
      const send = Spy.make<[number]>()
      const matches = Spy.make(([_n]: readonly [number]) => false)
      const waiter = yield* Effect.forkChild(Spy.awaitCall(send, matches), { startImmediately: true })
      send(1)
      yield* Fiber.interrupt(waiter)
      send(2)
      assert.lengthOf(Spy.calls(matches), 1)
    }))

  it.effect("isolates predicate defects from the caller and other waiters", () =>
    Effect.gen(function*() {
      const send = Spy.make((n: number) => n + 1)
      const boom = new Error("boom")
      const broken = Spy.awaitCall(send, () => {
        throw boom
      })
      const waiter = yield* Effect.forkChild(broken, { startImmediately: true })
      const other = yield* Effect.forkChild(Spy.awaitCalls(send, 1), { startImmediately: true })
      assert.strictEqual(send(1), 2)
      yield* Fiber.join(other)
      assert.deepStrictEqual(yield* Fiber.await(waiter), Exit.die(boom))
      assert.deepStrictEqual(yield* Effect.exit(broken), Exit.die(boom))
    }))

  it.effect("observes reentrant calls in invocation order for every waiter", () =>
    Effect.gen(function*() {
      const send = Spy.make<[number]>()
      const nested = Spy.awaitCall(send, ([n]) => {
        if (n === 1) send(2)
        return n === 2 && Spy.calls(send)[1].result !== undefined
      })
      const first = yield* Effect.forkChild(nested, { startImmediately: true })
      const second = yield* Effect.forkChild(Spy.awaitCall(send, () => true), { startImmediately: true })
      send(1)
      assert.strictEqual(yield* Fiber.join(first), Spy.calls(send)[1])
      assert.strictEqual(yield* Fiber.join(second), Spy.calls(send)[0])
    }))

  it.effect("replays each call once when a waiter registers during delivery", () =>
    Effect.gen(function*() {
      const send = Spy.make<[number]>()
      const matches = Spy.make(([n]: readonly [number]) => n === 3)
      let nested: Fiber.Fiber<Spy.Call<readonly [number], void>> | undefined
      const outer = yield* Effect.forkChild(
        Spy.awaitCall(send, () => {
          send(2)
          nested = Effect.runFork(Spy.awaitCall(send, matches))
          return true
        }),
        { startImmediately: true }
      )
      send(1)
      yield* Fiber.join(outer)
      send(3)
      assert.isDefined(nested)
      yield* Fiber.join(nested)
      assert.deepStrictEqual(Spy.args(matches), [[[1]], [[2]], [[3]]])
    }))

  it.effect("observes new calls when a predicate clears the history during replay", () =>
    Effect.gen(function*() {
      const send = Spy.make<[number]>()
      send(1)
      const match = yield* Spy.awaitCall(send, ([n]) => {
        if (n === 1) {
          Spy.clear(send)
          send(2)
        }
        return n === 2
      })
      assert.deepStrictEqual(match.args, [2])
    }))

  it.effect("keeps the first match when a live predicate clears and calls again", () =>
    Effect.gen(function*() {
      const send = Spy.make<[number]>()
      const wait = Spy.awaitCall(send, ([n]) => {
        if (n === 1) {
          Spy.clear(send)
          send(2)
        }
        return true
      })
      const waiter = yield* Effect.forkChild(wait, { startImmediately: true })
      send(1)
      assert.deepStrictEqual((yield* Fiber.join(waiter)).args, [1])
      assert.deepStrictEqual((yield* wait).args, [2])
    }))

  it.effect("observes an earlier run completing during exit replay", () =>
    Effect.gen(function*() {
      let first = true
      const attempt = Spy.effect(Effect.suspend(() => {
        if (!first) return Effect.succeed(1)
        first = false
        return Effect.never
      }))
      const running = yield* Effect.forkChild(attempt, { startImmediately: true })
      yield* attempt
      const match = yield* Spy.awaitExit(attempt, (exit) => {
        if (Exit.isSuccess(exit)) running.interruptUnsafe()
        return Exit.hasInterrupts(exit)
      }).pipe(Effect.timeoutOption("1 second"), Effect.forkChild({ startImmediately: true }))
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Fiber.join(match), Option.some(yield* Fiber.await(running)))
    }))

  it.effect("ignores cleared exits even after a new run reuses the index", () =>
    Effect.gen(function*() {
      const wait = Spy.effect(Effect.never)
      const old = yield* Effect.forkChild(wait, { startImmediately: true })
      const completion = yield* Effect.forkChild(Spy.awaitExit(wait, Exit.hasInterrupts), { startImmediately: true })
      Spy.clear(wait)
      const current = yield* Effect.forkChild(wait, { startImmediately: true })
      yield* Fiber.interrupt(old)
      assert.isUndefined(completion.pollUnsafe())
      yield* Fiber.interrupt(current)
      assert.strictEqual(yield* Fiber.join(completion), Spy.runs(wait)[0].exit)
    }))

  it.effect("distinguishes started runs from completed runs", () =>
    Effect.gen(function*() {
      const wait = Spy.effect(Effect.never)
      const completion = yield* Effect.forkChild(Spy.awaitExit(wait, Exit.hasInterrupts), { startImmediately: true })
      const started = yield* Effect.forkChild(Spy.awaitRuns(wait, 2), { startImmediately: true })
      const first = yield* Effect.forkChild(wait, { startImmediately: true })
      assert.isUndefined(started.pollUnsafe())
      const second = yield* Effect.forkChild(wait, { startImmediately: true })
      yield* Fiber.join(started)
      assert.isUndefined(completion.pollUnsafe())
      yield* Fiber.interrupt(second)
      assert.strictEqual(yield* Fiber.join(completion), Spy.runs(wait)[1].exit)
      yield* Fiber.interrupt(first)
      assert.strictEqual(yield* Spy.awaitExit(wait, Exit.isFailure), Spy.runs(wait)[0].exit)
      yield* wait.pipe(Spy.awaitRuns(2))
    }))

  it.effect("isolates exit predicate defects from the run and other waiters", () =>
    Effect.gen(function*() {
      const attempt = Spy.effect(Effect.succeed(42))
      const boom = new Error("boom")
      const broken = yield* Effect.forkChild(
        Spy.awaitExit(attempt, () => {
          throw boom
        }),
        { startImmediately: true }
      )
      const other = yield* Effect.forkChild(Spy.awaitExit(attempt, Exit.isSuccess), { startImmediately: true })
      assert.strictEqual(yield* attempt, 42)
      assert.deepStrictEqual(yield* Fiber.await(broken), Exit.die(boom))
      assert.strictEqual(yield* Fiber.join(other), Spy.runs(attempt)[0].exit)
    }))

  it.effect("stops checking exits after a waiter is interrupted", () =>
    Effect.gen(function*() {
      const attempt = Spy.effect(Effect.void)
      const matches = Spy.make(() => false)
      const waiter = yield* Effect.forkChild(Spy.awaitExit(attempt, matches), { startImmediately: true })
      yield* attempt
      yield* Fiber.interrupt(waiter)
      yield* attempt
      assert.lengthOf(Spy.calls(matches), 1)
    }))

  it.effect("returns matching failures as values and skips successes", () =>
    Effect.gen(function*() {
      const Status = Context.Service<string>("Status")
      const attempt = Spy.effect(Effect.flatMap(Effect.service(Status), (status) =>
        status === "busy" ? Effect.fail(status) : Effect.succeed(status)))
      yield* Effect.provideService(attempt, Status, "ready")
      const success = yield* attempt.pipe(Spy.awaitExit(Exit.isSuccess))
      assert.strictEqual(success.value, "ready")
      const waiter = yield* Effect.forkChild(Spy.awaitExit(attempt, Exit.isFailure), { startImmediately: true })
      assert.isUndefined(waiter.pollUnsafe())
      yield* Effect.exit(Effect.provideService(attempt, Status, "busy"))
      const failure = yield* Fiber.join(waiter)
      assert.strictEqual(Cause.squash(failure.cause), "busy")
    }))

  it.effect("accepts zero and rejects invalid counts and non-spies when run", () =>
    Effect.gen(function*() {
      const send = Spy.make()
      yield* Spy.awaitCalls(send, 0)
      yield* Spy.awaitRuns(Spy.effect(Effect.never), 0)
      for (const count of [-1, 0.5, NaN, Infinity]) {
        assert.isTrue(Exit.hasDies(yield* Effect.exit(Spy.awaitCalls(send, count))))
      }
      assert.isTrue(Exit.hasDies(yield* Effect.exit(Spy.awaitCalls(Math.abs, 1))))
      assert.isTrue(Exit.hasDies(yield* Effect.exit(Spy.awaitExit(Effect.void, Exit.isSuccess))))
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

  it.effect("matches a call before its implementation throws and retains its final result", () =>
    Effect.gen(function*() {
      const boom = new Error("boom")
      const fail = Spy.make(() => {
        throw boom
      })
      const waiter = yield* Effect.forkChild(Spy.awaitCall(fail, () => Spy.calls(fail)[0].result === undefined), {
        startImmediately: true
      })
      assert.throws(fail, boom)
      const call = yield* Fiber.join(waiter)
      assert.strictEqual(call, Spy.calls(fail)[0])
      assert.deepStrictEqual(call.result, Result.fail(boom))
    }))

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

  it("records calls through the wrapper while internal calls use the original receiver", () => {
    const store = Spy.wrap({
      get(id: string) {
        return id
      },
      read(id: string) {
        return this.get(id)
      }
    })
    assert.strictEqual(store.read("a"), "a")
    assert.deepStrictEqual(Spy.args(store.read), [["a"]])
    assert.lengthOf(Spy.calls(store.get), 0)
  })

  it("can record self calls with a wrapper receiver and forwards writes", () => {
    const original = {
      count: 0,
      increment() {
        return ++this.count
      },
      twice() {
        return this.increment() + this.increment()
      }
    }
    const wrapped = Spy.wrap(original, { receiver: "wrapper" })
    assert.strictEqual(wrapped.twice(), 3)
    assert.strictEqual(original.count, 2)
    assert.lengthOf(Spy.calls(wrapped.increment), 2)
    assert.lengthOf(Spy.calls(wrapped.twice), 1)
  })

  it("can preserve bound and proxied constructors by identity", () => {
    class Item {
      constructor(readonly id: number) {}
    }
    const original = { Bound: Item.bind(null), Proxied: new Proxy(Item, {}), read: () => 1 }
    const service = Spy.wrap(original, { exclude: ["Bound", "Proxied"] })
    assert.strictEqual(service.Bound, original.Bound)
    assert.strictEqual(service.Proxied, original.Proxied)
    assert.instanceOf(new service.Bound(1), Item)
    assert.instanceOf(new service.Proxied(2), Item)
    assert.isTrue(Spy.isSpy(service.read))
  })

  it.effect("forwards wrapper options to each layer build", () =>
    Effect.gen(function*() {
      const Counter = Context.Service<{ next(): number; read(): number; reset(): void }>("Counter")
      const original = Object.freeze({
        next() {
          return this.read() + 1
        },
        read() {
          return 1
        },
        reset() {}
      })
      const layer = Spy.layer(Counter, { receiver: "wrapper", exclude: ["reset"] }).pipe(
        Layer.provide(Layer.succeed(Counter, original))
      )
      const counter = yield* Effect.provide(Effect.service(Counter), layer)
      assert.strictEqual(counter.next(), 2)
      assert.lengthOf(Spy.calls(counter.read), 1)
      assert.strictEqual(counter.reset, original.reset)
    }))

  it("records frozen methods without changing the original service", () => {
    const service = { read: () => 42 }
    const wrapped = Spy.wrap(service)
    const read = wrapped.read
    Object.freeze(service)
    assert.strictEqual(wrapped.read, read)
    assert.strictEqual(wrapped.read(), 42)
    assert.lengthOf(Spy.calls(read), 1)
    const frozen = Spy.wrap(service)
    assert.strictEqual(frozen.read(), 42)
    assert.lengthOf(Spy.calls(frozen.read), 1)
    assert.isFalse(Spy.isSpy(service.read))
    assert.deepStrictEqual(Object.keys(frozen), ["read"])
    assert.strictEqual({ ...frozen }.read, frozen.read)
    assert.isFalse(Reflect.set(frozen, "read", () => 0))
  })

  it("forwards property changes, symbols and enumeration to the original service", () => {
    const read = Symbol("read")
    class Service {
      [read]() {
        return this.value
      }
      value = 1
    }
    const service = new Service()
    const wrapped = Spy.wrap(service)
    assert.instanceOf(wrapped, Service)
    assert.isTrue(read in wrapped)
    wrapped.value = 2
    assert.strictEqual(wrapped[read](), 2)
    assert.lengthOf(Spy.calls(wrapped[read]), 1)
    assert.strictEqual(service.value, 2)
    assert.isTrue(Reflect.defineProperty(wrapped, "label", { configurable: true, enumerable: true, value: "test" }))
    assert.deepStrictEqual(Object.keys(wrapped), ["value", "label"])
    assert.strictEqual(Reflect.get(service, "label"), "test")
    assert.isTrue(Reflect.deleteProperty(wrapped, "label"))
    assert.isFalse("label" in service)
  })

  it.effect("shares a getter's history while retaining each function's captured values", () =>
    Effect.gen(function*() {
      class Service {
        #version = 0
        get read() {
          const version = ++this.#version
          return (key: string) => [key, version]
        }
      }
      const wrapped = Spy.wrap(new Service())
      const first = wrapped.read
      const waiter = yield* Effect.forkChild(Spy.awaitCalls(first, 2), { startImmediately: true })
      assert.deepStrictEqual(wrapped.read("b"), ["b", 2])
      assert.deepStrictEqual(first("a"), ["a", 1])
      assert.deepStrictEqual(Spy.args(wrapped.read), [["b"], ["a"]])
      yield* Fiber.join(waiter)
      Spy.clear(wrapped.read)
      assert.lengthOf(Spy.calls(first), 0)
    }))

  it("preserves class identity and refreshes replaced methods", () => {
    class Item {
      constructor(readonly id: number) {}
    }
    const service = { Item, read: () => 1 }
    const wrapped = Spy.wrap(service)
    assert.strictEqual(wrapped.Item, Item)
    assert.isFalse(Spy.isSpy(wrapped.Item))
    assert.isFalse(Spy.isSpy(wrapped))
    const first = wrapped.read
    service.read = () => 2
    assert.strictEqual(wrapped.read(), 2)
    assert.lengthOf(Spy.calls(first), 0)
    assert.lengthOf(Spy.calls(wrapped.read), 1)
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

  it.effect("records interruption when the scheduler yields as soon as the run is visible", () =>
    Effect.gen(function*() {
      const wait = Spy.effect(Effect.never)
      const scheduler = new Scheduler.MixedScheduler()
      let yielded = false
      scheduler.shouldYield = () => {
        if (yielded || Spy.runs(wait).length === 0) return false
        yielded = true
        return true
      }
      const fiber = Effect.runFork(wait, { scheduler })
      yield* Fiber.interrupt(fiber)
      assert.isTrue(yielded)
      const exit = yield* Fiber.await(fiber)
      assert.isTrue(Exit.hasInterrupts(exit))
      assert.deepStrictEqual(Spy.runs(wait)[0].exit, exit)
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
      assert.strictEqual(yield* Spy.awaitCall(store.get, ([key]) => key === "a"), Spy.calls(store.get)[0])
      assert.deepStrictEqual(Spy.args(store.get), [["a"]])
      assert.isFalse(Spy.isSpy(store.check))
      assert.isTrue(Exit.hasDies(yield* Effect.exit(store.check(1))))
    }))
})
