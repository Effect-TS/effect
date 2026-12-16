import { describe, it } from "@effect/vitest"
import { Clock, Deferred, Duration, Effect, Exit, Fiber, pipe, Pool, Ref, Schedule, Scheduler, Scope } from "effect"
import { Assert, TestClock } from "effect/testing"
import { collectGarbage } from "./utils/gc.ts"

const waitUntil = (predicate: () => boolean) =>
  Effect.repeat(Effect.andThen(Effect.yieldNow, Effect.sync(predicate)), { until: (done) => done })

describe("Pool", () => {
  it.effect("admits requests in FIFO order when a borrower immediately reacquires", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("connection"), size: 1 })
      let asked = 0
      const admitted: Array<number> = []
      const use = Effect.scoped(Effect.gen(function*() {
        const ticket = asked++
        yield* Pool.get(pool)
        admitted.push(ticket)
        yield* Effect.sleep("10 millis")
      }))
      const chained = yield* Effect.forkChild(Effect.repeat(use, { times: 2 }))
      const others = yield* Effect.forEach([1, 2, 3], (at) => Effect.forkChild(Effect.delay(use, at)))

      yield* TestClock.adjust("100 millis")
      yield* Fiber.join(chained)
      yield* Fiber.joinAll(others)
      Assert.equals(admitted, [0, 1, 2, 3, 4, 5])
    }))

  it.effect("an item's release returns its lease when its effect runs, not when it is built", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("item"), size: 1 })
      yield* Scope.provide(Pool.get(pool), yield* Scope.make())
      const [item] = pool.state.items
      const release = item.release(Exit.void)
      Assert.strictEquals(item.refCount, 1)
      yield* release
      Assert.strictEquals(item.refCount, 0)
    }))

  it.effect("preallocates pool items", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      yield* Pool.make({ acquire: get, size: 10 })
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 10 })
      const result = yield* Ref.get(count)
      Assert.strictEquals(result, 10)
    }))

  // it.effect("benchmark", () =>
  //   Effect.gen(function*() {
  //     const get = Effect.succeed("resource")
  //     const pool = yield* Pool.make({ acquire: get, size: 10 })
  //     yield* Pool.get(pool).pipe(
  //       Effect.scoped,
  //       Effect.repeatN(10000),
  //       Console.withTime("Pool.get")
  //     )
  //   }))

  it.effect("cleans up items when shut down", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const scope = yield* Scope.make()
      yield* Scope.provide(Pool.make({ acquire: get, size: 10 }), scope)
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 10 })
      yield* Scope.close(scope, Exit.succeed(void 0))
      const result = yield* Ref.get(count)
      Assert.strictEquals(result, 0)
    }))

  it.effect("shutdown waits for borrowed items before releasing owner dependencies", () =>
    Effect.gen(function*() {
      const events: Array<string> = []
      const owner = yield* Scope.make()
      const borrower = yield* Scope.make()
      yield* Scope.addFinalizer(owner, Effect.sync(() => events.push("owner-dependency-released")))
      const pool = yield* Pool.make({
        size: 1,
        acquire: Effect.acquireRelease(
          Effect.succeed("resource"),
          () => Effect.sync(() => events.push("resource-released"))
        )
      }).pipe(Scope.provide(owner))
      yield* Pool.get(pool).pipe(Scope.provide(borrower))
      const closing = yield* Effect.forkChild(Scope.close(owner, Exit.void), { startImmediately: true })
      yield* Effect.yieldNow
      yield* Scope.close(borrower, Exit.void)
      yield* Fiber.join(closing)
      Assert.equals(events, ["resource-released", "owner-dependency-released"])
    }))

  it.effect("a later finalizer of the pool's scope can get an item after idle items expire", () =>
    Effect.gen(function*() {
      let acquired = 0
      const scope = yield* Scope.make()
      const pool = yield* Pool.makeWithTTL({
        acquire: Effect.sync(() => ++acquired),
        min: 0,
        max: 1,
        timeToLive: "1 second"
      }).pipe(Scope.provide(scope))
      let result: Exit.Exit<number> | undefined
      yield* Scope.addFinalizer(
        scope,
        Effect.scoped(Pool.get(pool)).pipe(Effect.exit, Effect.map((exit) => (result = exit)))
      )
      yield* Effect.scoped(Pool.get(pool))
      yield* TestClock.adjust("2 seconds")

      // Finalizers are uninterruptible: bound the wait by polling, and detach
      // the close so a hang cannot block the test's cleanup.
      const closing = yield* Effect.forkDetach(Scope.close(scope, Exit.void))
      for (let i = 0; i < 100 && closing.pollUnsafe() === undefined; i++) yield* Effect.yieldNow
      Assert.defined(closing.pollUnsafe(), "Scope.close did not return")
      Assert.equals(result, Exit.succeed(2))
    }))

  it.effect("defects don't prevent cleanup", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Effect.andThen(Ref.update(count, (n) => n - 1), Effect.die("boom"))
      )
      const scope = yield* Scope.make()
      yield* Scope.provide(Pool.make({ acquire: get, size: 10 }), scope)
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 10 })
      yield* Scope.close(scope, Exit.succeed(void 0))
      const result = yield* Ref.get(count)
      Assert.strictEquals(result, 0)
    }))

  it.effect("acquire one item", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const pool = yield* Pool.make({ acquire: get, size: 10 })
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 10 })
      const item = yield* Pool.get(pool)
      Assert.strictEquals(item, 1)
    }))

  it.effect("keeps failed background capacity until a borrower reaches it", () =>
    Effect.gen(function*() {
      const releaseFailure = yield* Deferred.make<void>()
      const failed = yield* Deferred.make<void>()
      let attempts = 0
      const pool = yield* Pool.makeWithTTL({
        acquire: Effect.suspend(() => {
          const attempt = ++attempts
          return attempt === 2
            ? Effect.andThen(
              Deferred.await(releaseFailure),
              Effect.andThen(
                Deferred.succeed(failed, undefined),
                Effect.fail("background")
              )
            )
            : Effect.succeed(attempt)
        }),
        min: 2,
        max: 3,
        timeToLive: Duration.infinity
      })
      yield* waitUntil(() => pool.state.availableHead?.exit._tag === "Success")
      yield* Deferred.succeed(releaseFailure, undefined)
      yield* Deferred.await(failed)
      yield* waitUntil(() => pool.state.items.size === 2)
      for (let i = 0; i < 5; i++) {
        Assert.strictEquals(yield* Pool.use(pool, Effect.succeed), 1)
      }
      Assert.strictEquals(attempts, 2)
      Assert.strictEquals(pool.state.items.size, 2)
      const owner = yield* Scope.make()
      Assert.strictEquals(yield* Scope.provide(Pool.get(pool), owner), 1)
      Assert.strictEquals(yield* Pool.use(pool, Effect.succeed), 3)
      Assert.strictEquals(attempts, 3)
      yield* Scope.close(owner, Exit.void)
    }))

  it.live("blocks when item not available", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const pool = yield* Pool.make({ acquire: get, size: 10 })
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 10 })
      yield* Effect.all(Effect.replicate(10)(Pool.get(pool)))
      const result = yield* Effect.scoped(Pool.get(pool)).pipe(
        Effect.forkChild({ startImmediately: true })
      )
      yield* Effect.sleep(10)
      Assert.isUndefined(result.pollUnsafe())
    }))

  it.effect("reuse released items", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const pool = yield* Pool.make({ acquire: get, size: 10 })
      yield* Effect.replicateEffect(99)(Effect.scoped(Pool.get(pool)))
      const result = yield* Ref.get(count)
      Assert.strictEquals(result, 10)
    }))

  it.effect("invalidate item", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const pool = yield* Pool.make({ acquire: get, size: 10 })
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 10 })
      yield* Pool.invalidate(pool, 1)
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 10 })
      const result = yield* Effect.scoped(Pool.get(pool))
      const value = yield* Ref.get(count)
      Assert.strictEquals(result, 2)
      Assert.strictEquals(value, 10)
    }))

  it.effect("invalidate all items in pool and check that pool.get doesn't hang forever", () =>
    Effect.gen(function*() {
      const allocated = yield* Ref.make(0)
      const finalized = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(allocated, (n) => n + 1),
        () => Ref.update(finalized, (n) => n + 1)
      )
      const pool = yield* Pool.make({ acquire: get, size: 2 })
      yield* Effect.repeat(Ref.get(allocated), { until: (n) => n === 2 })
      yield* Pool.invalidate(pool, 1)
      yield* Pool.invalidate(pool, 2)
      const result = yield* Effect.scoped(Pool.get(pool))
      const allocatedCount = yield* Ref.get(allocated)
      const finalizedCount = yield* Ref.get(finalized)
      Assert.strictEquals(result, 3)
      Assert.strictEquals(allocatedCount, 4)
      Assert.strictEquals(finalizedCount, 2)
    }))

  it.live("retry on failed acquire should not exhaust pool", () =>
    Effect.gen(function*() {
      const acquire = Effect.as(Effect.fail("error"), 1)
      const pool = yield* Pool.makeWithTTL({ acquire, min: 0, max: 1, timeToLive: Duration.infinity })
      const result = yield* pipe(
        Effect.scoped(Effect.retry(Pool.get(pool), { times: 5 })),
        Effect.timeoutOrElse({
          orElse: () => Effect.fail("timeout"),
          duration: Duration.seconds(1)
        }),
        Effect.flip
      )
      Assert.strictEquals(result, "error")
    }))

  it.live("every borrower gets a failed acquisition wherever it yields", () =>
    Effect.gen(function*() {
      for (const borrowers of [1, 3]) {
        for (let budget = 1; budget <= 32; budget++) {
          const pool = yield* Pool.makeWithTTL({
            acquire: Effect.fail("error"),
            min: 0,
            max: 1,
            timeToLive: Duration.infinity
          })
          const fibers = yield* Effect.forEach(Array.from({ length: borrowers }), () =>
            Effect.forkChild(
              Effect.flip(Effect.scoped(Pool.get(pool))).pipe(
                Effect.provideService(Scheduler.MaxOpsBeforeYield, budget)
              ),
              { startImmediately: true }
            ))
          const results = yield* Fiber.joinAll(fibers).pipe(
            Effect.timeoutOrElse({ duration: Duration.seconds(1), orElse: () => Effect.succeed("timeout") })
          )
          Assert.equals(
            results,
            Array(borrowers).fill("error"),
            `${borrowers} borrowers, MaxOpsBeforeYield ${budget}`
          )
        }
      }
    }))

  it.live("a borrower gets its own failed acquisition, not an earlier one", () =>
    Effect.gen(function*() {
      for (let budget = 1; budget <= 32; budget++) {
        let acquired = 0
        const pool = yield* Pool.makeWithTTL({
          acquire: Effect.suspend(() => Effect.fail(acquired++ === 0 ? "stale" : "fresh")),
          min: 1,
          max: 2,
          targetUtilization: 0.5,
          timeToLive: Duration.infinity
        })
        yield* waitUntil(() => pool.state.availableHead !== undefined)
        const error = yield* Effect.flip(Effect.scoped(Pool.get(pool))).pipe(
          Effect.provideService(Scheduler.MaxOpsBeforeYield, budget),
          Effect.timeout(Duration.seconds(1))
        )
        Assert.strictEquals(error, "fresh", `MaxOpsBeforeYield ${budget}`)
      }
    }))

  it.live("a failure acquired beside a healthy item still settles its borrower", () =>
    Effect.gen(function*() {
      const gate = yield* Deferred.make<void>()
      let acquired = 0
      const acquire = Effect.andThen(
        Deferred.await(gate),
        Effect.suspend(() => acquired++ === 1 ? Effect.fail("error") : Effect.succeed(acquired))
      )
      const pool = yield* Pool.make({ acquire, size: 2 })
      const fibers = yield* Effect.forEach([1, 2], () =>
        Effect.forkChild(Effect.exit(Pool.get(pool)), { startImmediately: true }))
      yield* waitUntil(() =>
        pool.state.waiters.size === 2
      )
      yield* Deferred.succeed(gate, void 0)
      // The first lease stays open, so the second borrower cannot wait for it.
      yield* Effect.timeout(Fiber.joinAll(fibers), Duration.seconds(1))
    }))

  it.effect("stops acquiring once the last waiting borrower has its failure", () =>
    Effect.gen(function*() {
      let attempts = 0
      const pool = yield* Pool.make({
        acquire: Effect.suspend(() =>
          Effect.delay(++attempts === 1 ? Effect.fail("boom") : Effect.succeed(attempts), "20 millis")
        ),
        size: 1
      })
      const failed = yield* Effect.forkChild(Effect.flip(Effect.scoped(Pool.get(pool))))
      yield* TestClock.adjust("20 millis")
      Assert.strictEquals(yield* Fiber.join(failed), "boom")
      yield* TestClock.adjust("1 second")
      Assert.strictEquals(attempts, 1)
      const next = yield* Effect.forkChild(Effect.scoped(Pool.get(pool)))
      yield* TestClock.adjust("20 millis")
      Assert.strictEquals(yield* Fiber.join(next), 2)
    }))

  it.effect("compositional retry", () =>
    Effect.gen(function*() {
      const cond = (i: number) => (i <= 10 ? Effect.fail(i) : Effect.succeed(i))
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1).pipe(
          Effect.flatMap(cond)
        ),
        () => Ref.update(count, (n) => n - 1)
      )
      const pool = yield* Pool.make({ acquire: get, size: 10 })
      const result = yield* Effect.retry(Effect.scoped(Pool.get(pool)), Schedule.forever)
      Assert.strictEquals(result, 11)
    }))

  describe("usage TTL idle timeout", () => {
    it.effect("retires an idle item one TTL after its last release", () =>
      Effect.gen(function*() {
        const pool = yield* Pool.makeWithTTL({
          acquire: Effect.succeed("resource"),
          min: 0,
          max: 1,
          timeToLive: 1000,
          timeToLiveStrategy: "usage"
        })
        yield* TestClock.adjust(50)
        yield* Pool.use(pool, Effect.succeed)
        yield* TestClock.adjust(999)
        Assert.strictEquals(pool.state.items.size, 1)
        yield* TestClock.adjust(1)
        Assert.strictEquals(pool.state.items.size, 0)
      }))

    it.effect("shrinks to min in idle order rather than acquisition order", () =>
      Effect.gen(function*() {
        let acquired = 0
        const finalized: Array<number> = []
        const pool = yield* Pool.makeWithTTL({
          acquire: Effect.acquireRelease(
            Effect.sync(() => ++acquired),
            (value) => Effect.sync(() => finalized.push(value))
          ),
          min: 1,
          max: 3,
          timeToLive: 1000,
          timeToLiveStrategy: "usage"
        })
        const first = yield* Scope.fork(yield* Effect.scope)
        const second = yield* Scope.fork(yield* Effect.scope)
        const third = yield* Scope.fork(yield* Effect.scope)
        Assert.strictEquals(yield* Pool.get(pool).pipe(Scope.provide(first)), 1)
        Assert.strictEquals(yield* Pool.get(pool).pipe(Scope.provide(second)), 2)
        Assert.strictEquals(yield* Pool.get(pool).pipe(Scope.provide(third)), 3)

        yield* TestClock.adjust(100)
        yield* Scope.close(second, Exit.void)
        yield* TestClock.adjust(100)
        yield* Scope.close(first, Exit.void)
        yield* TestClock.adjust(100)
        yield* Scope.close(third, Exit.void)
        yield* TestClock.adjust(700)
        Assert.equals(finalized, [])
        yield* TestClock.adjust(1000)
        Assert.equals(finalized, [2, 1])
        Assert.strictEquals(pool.state.items.size, 1)
        yield* TestClock.adjust(2000)
        Assert.equals(finalized, [2, 1])
        Assert.strictEquals(yield* Pool.use(pool, Effect.succeed), 3)
        Assert.strictEquals(acquired, 3)
      }))

    it.effect("retains items used every 3 seconds across TTL sweeps", () =>
      Effect.gen(function*() {
        let acquired = 0
        const pool = yield* Pool.makeWithTTL({
          acquire: Effect.sync(() => ++acquired),
          min: 0,
          max: 10,
          timeToLive: "10 seconds",
          timeToLiveStrategy: "usage"
        })
        for (let i = 0; i < 20; i++) {
          yield* Effect.scoped(Pool.get(pool))
          yield* TestClock.adjust("3 seconds")
        }
        Assert.strictEquals(acquired, 1)
      }))

    it.effect("measures idle time with the pool clock when a release runs under another clock", () =>
      Effect.gen(function*() {
        const pool = yield* Pool.makeWithTTL({
          acquire: Effect.succeed("resource"),
          min: 0,
          max: 1,
          timeToLive: 1000,
          timeToLiveStrategy: "usage"
        })
        const clock = yield* Clock.Clock
        yield* Pool.use(pool, Effect.succeed).pipe(
          Effect.provideService(Clock.Clock, { ...clock, currentTimeMillisUnsafe: () => 1_000_000 })
        )
        yield* TestClock.adjust(999)
        Assert.strictEquals(pool.state.items.size, 1)
        yield* TestClock.adjust(1)
        Assert.strictEquals(pool.state.items.size, 0)
      }))
  })

  it.effect("max pool size", () =>
    Effect.gen(function*() {
      const deferred = yield* Deferred.make<void>()
      const count = yield* Ref.make(0)
      const acquire = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const pool = yield* Pool.makeWithTTL({
        acquire,
        min: 10,
        max: 15,
        timeToLive: Duration.seconds(60)
      })
      yield* pipe(
        Effect.scoped(Effect.andThen(
          Pool.get(pool),
          Deferred.await(deferred)
        )),
        Effect.forkChild,
        Effect.repeat({ times: 14 })
      )
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 15 })
      yield* Deferred.succeed(deferred, void 0)
      const max = yield* Ref.get(count)
      yield* TestClock.adjust(Duration.seconds(60))
      const min = yield* Ref.get(count)
      Assert.strictEquals(min, 10)
      Assert.strictEquals(max, 15)
    }))

  it.effect("max pool size with concurrency: 3", () =>
    Effect.gen(function*() {
      const deferred = yield* Deferred.make<void>()
      const count = yield* Ref.make(0)
      const acquire = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const pool = yield* Pool.makeWithTTL({
        acquire,
        min: 10,
        max: 15,
        concurrency: 3,
        timeToLive: Duration.seconds(60)
      })
      yield* pipe(
        Effect.scoped(Effect.andThen(
          Pool.get(pool),
          Deferred.await(deferred)
        )),
        Effect.forkChild,
        Effect.repeat({ times: 14 * 3 })
      )
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 15 })
      yield* Deferred.succeed(deferred, void 0)
      const max = yield* Ref.get(count)
      yield* TestClock.adjust(Duration.seconds(60))
      const min = yield* Ref.get(count)
      Assert.strictEquals(min, 10)
      Assert.strictEquals(max, 15)
    }))

  it.effect("usage TTL retains shared items with active borrowers", () =>
    Effect.gen(function*() {
      let acquired = 0
      const pool = yield* Pool.makeWithTTL({
        acquire: Effect.sync(() => ++acquired),
        min: 0,
        max: 2,
        concurrency: 2,
        timeToLive: Duration.seconds(60)
      })

      const scope1 = yield* Scope.fork(yield* Effect.scope)
      Assert.strictEquals(yield* Scope.provide(Pool.get(pool), scope1), 1)
      Assert.strictEquals(yield* Pool.get(pool), 1)
      Assert.strictEquals(yield* Effect.scoped(Pool.get(pool)), 2)
      yield* TestClock.adjust(Duration.seconds(60))
      Assert.strictEquals(pool.state.invalidated.size, 0)
      Assert.strictEquals(pool.state.items.size, 1)
      yield* Scope.close(scope1, Exit.void)
      Assert.strictEquals(yield* Pool.get(pool), 1)
      Assert.strictEquals(yield* Pool.get(pool), 3)
      Assert.strictEquals(yield* Pool.get(pool), 3)
      Assert.strictEquals(acquired, 3)
    }))

  it.effect("reserve takes an item out of shared circulation", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const acquire = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const pool = yield* Pool.makeWithTTL({
        acquire,
        min: 0,
        max: 2,
        concurrency: 2,
        timeToLive: Duration.seconds(60)
      })

      const scope1 = yield* Scope.make()
      Assert.strictEquals(yield* Scope.provide(Pool.get(pool), scope1), 1)
      const reservation = yield* Scope.make()
      yield* Scope.provide(Pool.reserve(pool, 1), reservation)
      // The reserved item counts as fully used, so the pool opens a second one
      // and both checkouts share it.
      Assert.strictEquals(yield* Scope.provide(Pool.get(pool), scope1), 2)
      Assert.strictEquals(yield* Scope.provide(Pool.get(pool), scope1), 2)
      // Everything is saturated, so this checkout has to wait for the
      // reservation to release its capacity.
      const fiber = yield* pipe(
        Scope.provide(Pool.get(pool), scope1),
        Effect.forkChild({ startImmediately: true })
      )
      yield* Scope.close(reservation, Exit.void)
      Assert.strictEquals(yield* Fiber.join(fiber), 1)
      Assert.strictEquals(yield* Ref.get(count), 2)
      yield* Scope.close(scope1, Exit.void)
    }))

  it.effect("releasing a shared borrower preserves an active reservation", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1, concurrency: 2 })
      const owner = yield* Scope.make()
      const borrower = yield* Scope.make()
      const reservation = yield* Scope.make()
      yield* Pool.get(pool).pipe(Scope.provide(owner))
      yield* Pool.get(pool).pipe(Scope.provide(borrower))
      yield* Pool.reserve(pool, "resource").pipe(Scope.provide(reservation))

      yield* Scope.close(borrower, Exit.void)
      const next = yield* Pool.use(pool, Effect.succeed).pipe(Effect.forkChild({ startImmediately: true }))
      const beforeRelease = next.pollUnsafe()
      yield* Scope.close(reservation, Exit.void)
      const result = yield* Fiber.join(next)
      yield* Scope.close(owner, Exit.void)

      Assert.isUndefined(beforeRelease)
      Assert.strictEquals(result, "resource")
    }))

  it.effect("overlapping reservations keep an item reserved until both close", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1, concurrency: 2 })
      const owner = yield* Scope.make()
      const first = yield* Scope.make()
      const second = yield* Scope.make()
      yield* Pool.get(pool).pipe(Scope.provide(owner))
      yield* Pool.reserve(pool, "resource").pipe(Scope.provide(first))
      yield* Pool.reserve(pool, "resource").pipe(Scope.provide(second))
      // One lease plus one reservation; the overlapping reservation must not
      // count usage again.
      Assert.strictEquals(pool.state.usage, 2)

      yield* Scope.close(first, Exit.void)
      Assert.strictEquals(pool.state.usage, 2)
      const next = yield* Pool.use(pool, Effect.succeed).pipe(Effect.forkChild({ startImmediately: true }))
      const beforeRelease = next.pollUnsafe()
      yield* Scope.close(second, Exit.void)
      const result = yield* Fiber.join(next)
      yield* Scope.close(owner, Exit.void)

      Assert.isUndefined(beforeRelease)
      Assert.strictEquals(result, "resource")
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("releasing a reservation wakes all available slots after borrowers return", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1, concurrency: 2 })
      const owner = yield* Scope.make()
      const reservation = yield* Scope.make()
      const borrowers = yield* Scope.make()
      yield* Pool.get(pool).pipe(Scope.provide(owner))
      yield* Pool.reserve(pool, "resource").pipe(Scope.provide(reservation))
      yield* Scope.close(owner, Exit.void)

      const first = yield* Pool.get(pool).pipe(Scope.provide(borrowers), Effect.forkChild({ startImmediately: true }))
      const second = yield* Pool.get(pool).pipe(Scope.provide(borrowers), Effect.forkChild({ startImmediately: true }))
      const beforeRelease = [first.pollUnsafe(), second.pollUnsafe()]
      yield* Scope.close(reservation, Exit.void)
      yield* TestClock.adjust(0)
      const afterRelease = [first.pollUnsafe(), second.pollUnsafe()]
      yield* Fiber.interrupt(first)
      yield* Fiber.interrupt(second)
      yield* Scope.close(borrowers, Exit.void)

      Assert.equals(beforeRelease, [undefined, undefined])
      Assert.equals(afterRelease, [Exit.succeed("resource"), Exit.succeed("resource")])
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("usage TTL preserves reservations and waits for capacity", () =>
    Effect.gen(function*() {
      let acquired = 0
      const pool = yield* Pool.makeWithTTL({
        acquire: Effect.sync(() => ++acquired),
        min: 0,
        max: 2,
        concurrency: 2,
        timeToLive: 1000
      })
      const owner = yield* Scope.fork(yield* Effect.scope)
      const reservation = yield* Scope.fork(yield* Effect.scope)
      yield* Pool.get(pool).pipe(Scope.provide(owner))
      yield* Pool.reserve(pool, 1).pipe(Scope.provide(reservation))
      yield* Pool.use(pool, Effect.succeed)
      yield* TestClock.adjust(1000)
      Assert.strictEquals(pool.state.items.size, 1)
      Assert.strictEquals(pool.state.invalidated.size, 0)

      const first = yield* Pool.get(pool).pipe(Scope.provide(owner))
      const second = yield* Pool.get(pool).pipe(Scope.provide(owner))
      const next = yield* Pool.use(pool, Effect.succeed).pipe(Effect.forkChild({ startImmediately: true }))
      Assert.isUndefined(next.pollUnsafe())
      yield* Scope.close(reservation, Exit.void)
      const result = yield* Fiber.join(next)
      yield* Scope.close(owner, Exit.void)

      Assert.equals([first, second], [3, 3])
      Assert.strictEquals(result, 1)
      Assert.strictEquals(acquired, 3)
      Assert.strictEquals(pool.state.usage, 0)

      const lease = yield* Scope.fork(yield* Effect.scope)
      const held = yield* Scope.fork(yield* Effect.scope)
      const item = yield* Pool.get(pool).pipe(Scope.provide(lease))
      yield* Pool.reserve(pool, item).pipe(Scope.provide(held))
      yield* TestClock.adjust(50)
      yield* Scope.close(lease, Exit.void)
      yield* TestClock.adjust(970)
      Assert.strictEquals(pool.state.items.size, 1)
      yield* Scope.close(held, Exit.void)
      yield* TestClock.adjust(29)
      Assert.strictEquals(pool.state.items.size, 1)
      yield* TestClock.adjust(1)
      Assert.strictEquals(pool.state.items.size, 0)
    }))

  it.effect("reserve is a no-op with concurrency one", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1 })
      const owner = yield* Scope.make()
      const reservation = yield* Scope.make()
      yield* Pool.get(pool).pipe(Scope.provide(owner))
      yield* Pool.reserve(pool, "resource").pipe(Scope.provide(reservation))
      yield* Scope.close(owner, Exit.void)

      const next = yield* Pool.use(pool, Effect.succeed).pipe(Effect.forkChild({ startImmediately: true }))
      const beforeRelease = next.pollUnsafe()
      yield* Scope.close(reservation, Exit.void)
      yield* Fiber.interrupt(next)

      Assert.equals(beforeRelease, Exit.succeed("resource"))
    }))

  it.effect.each([false, true])(
    "reservation cleanup does not revive removed items (shutdown: %s)",
    (shutdown) =>
      Effect.gen(function*() {
        let acquired = 0
        const released: Array<number> = []
        const poolScope = yield* Scope.make()
        const owner = yield* Scope.make()
        const reservation = yield* Scope.make()
        const pool = yield* Pool.make({
          acquire: Effect.acquireRelease(
            Effect.sync(() => ++acquired),
            (item) => Effect.sync(() => released.push(item))
          ),
          size: 1,
          concurrency: 2
        }).pipe(Scope.provide(poolScope))
        yield* Pool.get(pool).pipe(Scope.provide(owner))
        yield* Pool.reserve(pool, 1).pipe(Scope.provide(reservation))
        yield* Scope.close(owner, Exit.void)
        if (shutdown) {
          yield* Scope.close(poolScope, Exit.void)
        } else {
          yield* Pool.invalidate(pool, 1)
        }
        yield* Scope.close(reservation, Exit.void)
        const next = yield* Effect.exit(Pool.use(pool, Effect.succeed))
        yield* Scope.close(poolScope, Exit.void)

        if (shutdown) {
          Assert.isTrue(Exit.hasInterrupts(next))
          Assert.equals(released, [1])
        } else {
          Assert.equals(next, Exit.succeed(2))
          Assert.equals(released, [1, 2])
        }
        Assert.strictEquals(pool.state.usage, 0)
      })
  )

  it.effect("scale to zero", () =>
    Effect.gen(function*() {
      const deferred = yield* Deferred.make<void>()
      const count = yield* Ref.make(0)
      const acquire = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const pool = yield* Pool.makeWithTTL({
        acquire,
        min: 0,
        max: 10,
        concurrency: 3,
        timeToLive: Duration.seconds(60)
      })
      yield* pipe(
        Effect.scoped(Effect.andThen(
          Pool.get(pool),
          Deferred.await(deferred)
        )),
        Effect.forkChild,
        Effect.repeat({ times: 29 })
      )
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 10 })
      yield* Deferred.succeed(deferred, void 0)
      const max = yield* Ref.get(count)
      yield* TestClock.adjust(Duration.seconds(60))
      const min = yield* Ref.get(count)
      Assert.strictEquals(min, 0)
      Assert.strictEquals(max, 10)
    }))

  it.effect("max pool size creation strategy", () =>
    Effect.gen(function*() {
      const invalidated = yield* Ref.make(0)
      const acquire = Effect.acquireRelease(
        Effect.succeed("resource"),
        () => Ref.update(invalidated, (n) => n + 1)
      )
      const pool = yield* Pool.makeWithTTL({
        acquire,
        min: 10,
        max: 15,
        timeToLive: Duration.seconds(60),
        timeToLiveStrategy: "creation"
      })
      const scope = yield* Scope.make()
      yield* Pool.get(pool).pipe(
        Effect.repeat({ times: 14 }),
        Scope.provide(scope)
      )
      const one = yield* Ref.get(invalidated)
      yield* TestClock.adjust(Duration.seconds(60))
      const two = yield* Ref.get(invalidated)
      yield* Scope.close(scope, Exit.void)
      const three = yield* Ref.get(invalidated)
      Assert.strictEquals(one, 0)
      Assert.strictEquals(two, 0)
      Assert.strictEquals(three, 15)
    }))

  it.effect("shutdown robustness", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const scope = yield* Scope.make()
      const pool = yield* Scope.provide(Pool.make({ acquire: get, size: 10 }), scope)
      yield* pipe(
        Effect.scoped(Pool.get(pool)),
        Effect.forkChild,
        Effect.repeat({ times: 99 })
      )
      yield* Scope.close(scope, Exit.succeed(void 0))
      const result = yield* Effect.repeat(Ref.get(count), { until: (n) => n === 0 })
      Assert.strictEquals(result, 0)
    }))

  it.effect("shutdown with pending takers", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const scope = yield* Scope.make()
      const pool = yield* Scope.provide(Pool.make({ acquire: get, size: 10 }), scope)
      yield* pipe(
        Pool.get(pool),
        Scope.provide(scope),
        Effect.forkChild,
        Effect.repeat({ times: 99 })
      )
      yield* Scope.close(scope, Exit.succeed(void 0))
      const result = yield* Effect.repeat(Ref.get(count), { until: (n) => n === 0 })
      Assert.strictEquals(result, 0)
    }))

  it.effect("get is interruptible", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const fiberId = Fiber.getCurrent()!.id
      const pool = yield* Pool.make({ acquire: get, size: 10 })
      yield* Effect.repeat(Pool.get(pool), { times: 9 })
      const fiber = yield* Effect.forkChild(Pool.get(pool))
      yield* Fiber.interrupt(fiber)
      Assert.equals(fiber.pollUnsafe(), Exit.interrupt(fiberId))
    }))

  it.effect("get is interruptible with dynamic size", () =>
    Effect.gen(function*() {
      const get = Effect.never.pipe(Effect.forkScoped)
      const fiberId = Fiber.getCurrent()!.id
      const pool = yield* Pool.makeWithTTL({ acquire: get, min: 0, max: 10, timeToLive: Duration.infinity })
      yield* Effect.repeat(Pool.get(pool), { times: 9 })
      const fiber = yield* Effect.forkChild(Pool.get(pool))
      yield* Fiber.interrupt(fiber)
      Assert.equals(yield* Fiber.await(fiber), Exit.interrupt(fiberId))
    }))

  it.effect("interrupts pending gets without leaking usage", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1 })
      const scope = yield* Scope.make()
      yield* Scope.provide(Pool.get(pool), scope)
      const fibers: Array<Fiber.Fiber<string>> = []
      for (let i = 0; i < 10; i++) {
        fibers.push(yield* Effect.forkChild(Pool.get(pool), { startImmediately: true }))
      }
      yield* waitUntil(() => pool.state.waiters.size === fibers.length)
      yield* Effect.all(fibers.map(Fiber.interrupt), { concurrency: "unbounded", discard: true })
      Assert.strictEquals(pool.state.waiters.size, 0)
      Assert.strictEquals(pool.state.usage, 1)
      yield* Scope.close(scope, Exit.void)
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("does not re-wake waiters registered during notification", () =>
    Effect.gen(function*() {
      const acquire = yield* Deferred.make<void>()
      const pool = yield* Pool.makeWithTTL({
        acquire: Effect.as(Deferred.await(acquire), "resource"),
        min: 0,
        max: 1,
        timeToLive: Duration.infinity
      })
      const fibers: Array<Fiber.Fiber<string>> = []
      for (let i = 0; i < 10; i++) {
        fibers.push(yield* Effect.forkChild(Effect.scoped(Pool.get(pool)), { startImmediately: true }))
      }
      yield* waitUntil(() => pool.state.waiters.size === fibers.length)
      yield* Deferred.succeed(acquire, undefined)
      yield* Effect.all(fibers.map(Fiber.join), { concurrency: "unbounded", discard: true })
      Assert.strictEquals(pool.state.waiters.size, 0)
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("use borrows and returns an item", () =>
    Effect.gen(function*() {
      const count = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(count, (n) => n + 1),
        () => Ref.update(count, (n) => n - 1)
      )
      const pool = yield* Pool.make({ acquire: get, size: 2 })
      yield* Effect.repeat(Ref.get(count), { until: (n) => n === 2 })
      const results: Array<number> = []
      yield* Effect.repeat(
        Effect.tap(Pool.use(pool, (item) => Effect.succeed(item)), (item) =>
          Effect.sync(() => {
            results.push(item)
          })),
        { times: 9 }
      )
      // A borrow takes the item used most recently, so a sequence of them
      // stays on one item and leaves the other free to be reclaimed. Spreading
      // over both would leave neither warm and neither ever idle.
      Assert.equals(results, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1])
      Assert.strictEquals(yield* Ref.get(count), 2)
    }))

  it.effect("use releases the item on failure", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1 })
      const failure = yield* Effect.flip(Pool.use(pool, () => Effect.fail("boom")))
      Assert.strictEquals(failure, "boom")
      Assert.strictEquals(yield* Pool.use(pool, (item) => Effect.succeed(item)), "resource")
    }))

  it.effect("use releases the item on interruption", () =>
    Effect.gen(function*() {
      const started = yield* Deferred.make<void>()
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1 })
      const fiber = yield* Effect.forkChild(
        Pool.use(pool, () => Effect.andThen(Deferred.succeed(started, void 0), Effect.never)),
        { startImmediately: true }
      )
      yield* Deferred.await(started)
      yield* Fiber.interrupt(fiber)
      Assert.strictEquals(yield* Pool.use(pool, (item) => Effect.succeed(item)), "resource")
    }))

  it.effect("an interrupted use returns its lease", () =>
    Effect.gen(function*() {
      for (let budget = 2; budget <= 10; budget++) {
        const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1 })
        const fiber = yield* Effect.forkChild(
          Pool.use(pool, () => Effect.never).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, budget)),
          { startImmediately: true }
        )
        yield* Fiber.interrupt(fiber)
        Assert.strictEquals(pool.state.usage, 0, `MaxOpsBeforeYield ${budget}`)
        const next = yield* Effect.forkChild(Pool.use(pool, Effect.succeed), { startImmediately: true })
        Assert.defined(next.pollUnsafe(), `MaxOpsBeforeYield ${budget}`)
      }
    }))

  it.effect("use waits for an available item", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1 })
      const scope = yield* Scope.make()
      yield* Scope.provide(Pool.get(pool), scope)
      const fiber = yield* Effect.forkChild(
        Pool.use(pool, (item) => Effect.succeed(item)),
        { startImmediately: true }
      )
      Assert.isUndefined(fiber.pollUnsafe())
      yield* Scope.close(scope, Exit.void)
      Assert.strictEquals(yield* Fiber.join(fiber), "resource")
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("serves a waiter before a later borrower takes the released item", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1 })
      let busyBorrows = 0
      const busy = yield* Effect.forkChild(Effect.gen(function*() {
        for (let i = 0; i < 100; i++) {
          yield* Pool.use(pool, () => Effect.yieldNow)
          busyBorrows++
        }
      }))
      yield* Effect.yieldNow
      const waitedBorrows = yield* Pool.use(pool, () => Effect.sync(() => busyBorrows))
      yield* Fiber.join(busy)
      Assert.lessThanOrEqualTo(waitedBorrows, 1)
    }))

  it.effect("wakes the next waiter when a woken waiter interrupts another", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1, concurrency: 3 })
      const owner = yield* Scope.make()
      yield* Pool.get(pool).pipe(Scope.provide(owner))
      const reservation = yield* Scope.make()
      yield* Pool.reserve(pool, "resource").pipe(Scope.provide(reservation))
      let b: Fiber.Fiber<void> | undefined
      const a = yield* Effect.forkChild(
        Pool.use(pool, () => Effect.andThen(Effect.suspend(() => Fiber.interrupt(b!)), Effect.never)),
        { startImmediately: true }
      )
      b = yield* Effect.forkChild(Pool.use(pool, () => Effect.void), { startImmediately: true })
      const c = yield* Effect.forkChild(Pool.use(pool, Effect.succeed), { startImmediately: true })
      // Frees two slots: one for `a`, and one for `c` once `a` interrupts `b`.
      yield* Scope.close(reservation, Exit.void)
      Assert.strictEquals(yield* Fiber.join(c), "resource")
      Assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(b)))
      yield* Fiber.interrupt(a)
      yield* Scope.close(owner, Exit.void)
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("serves a waiter while another acquisition is still pending", () =>
    Effect.gen(function*() {
      const acquisitions = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
      let acquired = 0
      const pool = yield* Pool.make({
        acquire: Effect.suspend(() => {
          const index = acquired++
          return Effect.as(Deferred.await(acquisitions[index]), index)
        }),
        size: 2
      })
      const waiter = yield* Effect.forkChild(Pool.use(pool, Effect.succeed), { startImmediately: true })
      yield* Deferred.succeed(acquisitions[0], undefined)
      Assert.strictEquals(yield* Fiber.join(waiter), 0)
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("wakes the next waiter when a woken waiter is interrupted before it takes the item", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1 })
      const owner = yield* Scope.make()
      yield* Pool.get(pool).pipe(Scope.provide(owner))
      // Lets `first` yield once, as soon as it is woken.
      let yieldOnce = false
      const scheduler = yield* Scheduler.Scheduler
      const first = yield* Effect.forkChild(
        Pool.use(pool, Effect.succeed).pipe(Effect.provideService(Scheduler.Scheduler, {
          executionMode: scheduler.executionMode,
          makeDispatcher: () => scheduler.makeDispatcher(),
          shouldYield: (fiber) => {
            if (!yieldOnce) return scheduler.shouldYield(fiber)
            yieldOnce = false
            return true
          }
        })),
        { startImmediately: true }
      )
      const second = yield* Effect.forkChild(Pool.use(pool, Effect.succeed), { startImmediately: true })
      yield* Scope.close(owner, Exit.void)
      yieldOnce = true
      yield* Effect.yieldNow
      yield* Fiber.interrupt(first)
      Assert.strictEquals(yield* Fiber.join(second), "resource")
      Assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(first)))
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("wakes the next waiter when a woken waiter has yet to take its item", () =>
    Effect.gen(function*() {
      let acquired = 0
      const pool = yield* Pool.make({ acquire: Effect.sync(() => ++acquired), size: 2 })
      const owners = [yield* Scope.make(), yield* Scope.make()]
      for (const owner of owners) yield* Pool.get(pool).pipe(Scope.provide(owner))
      // Keeps `first` yielding, once woken, until `hold` is cleared.
      let hold = false
      const scheduler = yield* Scheduler.Scheduler
      const first = yield* Effect.forkChild(
        Pool.use(pool, () => Effect.never).pipe(Effect.provideService(Scheduler.Scheduler, {
          executionMode: scheduler.executionMode,
          makeDispatcher: () => scheduler.makeDispatcher(),
          shouldYield: (fiber) => hold || scheduler.shouldYield(fiber)
        })),
        { startImmediately: true }
      )
      const second = yield* Effect.forkChild(Pool.use(pool, Effect.succeed), { startImmediately: true })
      hold = true
      yield* Scope.close(owners[0], Exit.void)
      yield* Effect.yieldNow
      // `first` is awake but has not taken its item, so this wake is `second`'s.
      yield* Scope.close(owners[1], Exit.void)
      yield* Effect.yieldNow
      hold = false
      Assert.isNumber(yield* Fiber.join(second))
      yield* Fiber.interrupt(first)
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("wakes the next waiter when a waiter is woken during its interruption", () =>
    Effect.gen(function*() {
      // Each budget makes the interrupted waiter yield at a different point of
      // its cleanup, so the wake lands while that cleanup is in progress.
      for (let budget = 3; budget <= 10; budget++) {
        const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1 })
        const owner = yield* Scope.make()
        yield* Pool.get(pool).pipe(Scope.provide(owner))
        const first = yield* Effect.forkChild(
          Pool.use(pool, Effect.succeed).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, budget)),
          { startImmediately: true }
        )
        yield* waitUntil(() => pool.state.waiters.size === 1)
        const second = yield* Effect.forkChild(Pool.use(pool, Effect.succeed), { startImmediately: true })
        yield* Scope.close(owner, Exit.void)
        first.interruptUnsafe()
        Assert.strictEquals(yield* Fiber.join(second), "resource", `MaxOpsBeforeYield ${budget}`)
      }
    }))

  it.effect("use reports acquire failures", () =>
    Effect.gen(function*() {
      const pool = yield* Pool.makeWithTTL({
        acquire: Effect.fail("nope"),
        min: 0,
        max: 1,
        timeToLive: Duration.infinity
      })
      const failure = yield* Effect.flip(Pool.use(pool, () => Effect.void))
      Assert.strictEquals(failure, "nope")
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("finalizer is called for failed allocations", () =>
    Effect.gen(function*() {
      const scope = yield* Scope.make()
      const allocations = yield* Ref.make(0)
      const released = yield* Ref.make(0)
      const get = Effect.acquireRelease(
        Ref.updateAndGet(allocations, (n) => n + 1),
        () => Ref.update(released, (n) => n + 1)
      ).pipe(
        Effect.flatMap((n) => n <= 10 ? Effect.fail("boom") : Effect.succeed(n))
      )
      const pool = yield* Pool.make({ acquire: get, size: 10 }).pipe(
        Scope.provide(scope)
      )
      yield* Effect.repeat(Ref.get(released), { until: (n) => n === 10 })
      Assert.strictEquals(yield* Effect.scoped(Pool.get(pool)), 11)
      Assert.strictEquals(yield* Ref.get(allocations), 11)
      Assert.strictEquals(yield* Ref.get(released), 10)
      yield* Scope.close(scope, Exit.void)
    }))
  it.effect("runs strategy callbacks for a replacement before failed background cleanup", () =>
    Effect.gen(function*() {
      const cleanupStarted = yield* Deferred.make<void>()
      const resumeCleanup = yield* Deferred.make<void>()
      const replacementAcquired = yield* Deferred.make<void>()
      let acquired = 0
      let callbacks = 0
      const pool = yield* Pool.makeWithStrategy({
        acquire: Effect.gen(function*() {
          if (++acquired > 1) return "replacement"
          yield* Effect.addFinalizer(() =>
            Effect.andThen(
              Deferred.succeed(cleanupStarted, undefined),
              Deferred.await(resumeCleanup)
            )
          )
          return yield* Effect.fail("boom")
        }),
        min: 1,
        max: 2,
        strategy: {
          run: () => Effect.void,
          reclaim: () => Effect.undefined,
          onAcquire: Effect.fnUntraced(function*(item) {
            callbacks++
            if (Exit.isSuccess(item.exit)) yield* Deferred.succeed(replacementAcquired, undefined)
          })
        }
      })
      yield* Effect.addFinalizer(() => Deferred.succeed(resumeCleanup, undefined))
      yield* Deferred.await(cleanupStarted)
      Assert.strictEquals(yield* Effect.scoped(Pool.get(pool)), "replacement")
      yield* Effect.yieldNow
      Assert.strictEquals(yield* Deferred.isDone(replacementAcquired), true)
      Assert.strictEquals(acquired, 2)
      Assert.strictEquals(callbacks, 1)
      yield* Deferred.succeed(resumeCleanup, undefined)
    }))

  it.effect("serves a waiter from capacity a strategy reclaims", () =>
    Effect.gen(function*() {
      const reclaim = yield* Deferred.make<void>()
      const pool = yield* Pool.makeWithStrategy({
        acquire: Effect.succeed("resource"),
        min: 1,
        max: 1,
        concurrency: 2,
        strategy: {
          run: () => Effect.void,
          onAcquire: () => Effect.void,
          // Revive an invalidated item instead of acquiring a replacement.
          reclaim: (pool) =>
            Effect.suspend(() => {
              const item = pool.state.invalidated.values().next().value
              if (item === undefined) return Effect.undefined
              return Effect.andThen(
                Deferred.await(reclaim),
                Effect.sync(() => {
                  pool.state.invalidated.delete(item)
                  return item
                })
              )
            })
        }
      })
      const owner = yield* Scope.make()
      const borrower = yield* Scope.make()
      yield* Pool.get(pool).pipe(Scope.provide(owner))
      yield* Pool.get(pool).pipe(Scope.provide(borrower))
      const waiter = yield* Effect.forkChild(Pool.use(pool, Effect.succeed), { startImmediately: true })
      yield* Pool.invalidate(pool, "resource")
      yield* Scope.close(borrower, Exit.void)
      // Reclaiming the item frees the slot `borrower` returned.
      yield* Deferred.succeed(reclaim, undefined)
      Assert.strictEquals(yield* Fiber.join(waiter), "resource")
      yield* Scope.close(owner, Exit.void)
      Assert.strictEquals(pool.state.usage, 0)
    }))

  it.effect("admits one waiter per released lease", () =>
    Effect.gen(function*() {
      const acquired = yield* Ref.make(0)
      const pool = yield* Pool.makeWithTTL({
        acquire: Effect.succeed("item"),
        min: 0,
        max: 1,
        concurrency: 4,
        timeToLive: Duration.seconds(60)
      })
      const release = yield* Deferred.make<void>()
      const lease = Effect.scoped(Effect.andThen(
        Pool.get(pool),
        Effect.andThen(Ref.update(acquired, (n) => n + 1), Deferred.await(release))
      ))

      // Four leases saturate the only item; four more have to wait.
      const fibers = yield* Effect.all(
        Array.from({ length: 8 }, () => Effect.forkChild(lease, { startImmediately: true }))
      )
      yield* Effect.repeat(Ref.get(acquired), { until: (n) => n === 4 })

      // Releasing all four at once has to admit all four waiters. Reacting only
      // to the transition out of saturation wakes one and leaves three asleep
      // against an item that has room for them.
      yield* Deferred.succeed(release, undefined)
      yield* Effect.all(fibers.map(Fiber.join))
      Assert.strictEquals(yield* Ref.get(acquired), 8)
      Assert.strictEquals(pool.state.usage, 0)
    }))

  // Full GCs stall every concurrent test in the file, so run these on their own
  describe.skipIf(process.versions.bun !== undefined || process.versions.deno !== undefined)(
    "usage TTL retention",
    { concurrent: false },
    () => {
      it.effect("releases invalidated resources while at minimum size", () =>
        Effect.gen(function*() {
          const references: Array<WeakRef<object>> = []
          const control = new WeakRef({})
          let finalized = 0
          const pool = yield* Pool.makeWithTTL({
            acquire: Effect.acquireRelease(
              Effect.sync(() => ({})),
              () =>
                Effect.sync(() => {
                  finalized++
                })
            ),
            min: 1,
            max: 2,
            timeToLive: "1 hour"
          })
          for (let i = 0; i < 2; i++) {
            yield* Effect.scoped(Effect.gen(function*() {
              const value = yield* Pool.get(pool)
              references.push(new WeakRef(value))
              yield* Pool.invalidate(pool, value)
            }))
          }
          Assert.strictEquals(finalized, 2)
          yield* collectGarbage
          Assert.isUndefined(control.deref())
          for (const reference of references) Assert.isUndefined(reference.deref())
          Assert.strictEquals(pool.state.items.size, 1)
        }))

      it.effect("releases consumed acquisition failures", () =>
        Effect.gen(function*() {
          const references: Array<WeakRef<object>> = []
          const control = new WeakRef({})
          const pool = yield* Pool.makeWithTTL({
            acquire: Effect.suspend(() => {
              const error = {}
              references.push(new WeakRef(error))
              return Effect.fail(error)
            }),
            min: 0,
            max: 2,
            timeToLive: "1 hour"
          })
          for (let i = 0; i < 2; i++) {
            Assert.isExitFailure(yield* Effect.exit(Effect.scoped(Pool.get(pool))))
          }
          Assert.strictEquals(references.length, 2)
          yield* collectGarbage
          Assert.isUndefined(control.deref())
          for (const reference of references) Assert.isUndefined(reference.deref())
          Assert.strictEquals(pool.state.items.size, 0)
        }))

      it.effect("retries background failures during asynchronous cleanup without requeueing them", () =>
        Effect.gen(function*() {
          const references: Array<WeakRef<object>> = []
          const control = new WeakRef({})
          const cleanupStarted = yield* Deferred.make<void>()
          const resumeCleanup = yield* Deferred.make<void>()
          let acquired = 0
          let finalized = 0
          const pool = yield* Pool.makeWithTTL({
            acquire: Effect.gen(function*() {
              if (++acquired > 1) return "replacement"
              yield* Effect.addFinalizer(() =>
                Effect.gen(function*() {
                  yield* Deferred.succeed(cleanupStarted, undefined)
                  yield* Deferred.await(resumeCleanup)
                  finalized++
                })
              )
              const error = {}
              references.push(new WeakRef(error))
              return yield* Effect.fail(error)
            }),
            min: 1,
            max: 2,
            timeToLive: "1 hour"
          })
          yield* Effect.addFinalizer(() => Deferred.succeed(resumeCleanup, undefined))
          yield* Deferred.await(cleanupStarted)
          Assert.strictEquals(yield* Effect.scoped(Pool.get(pool)), "replacement")
          Assert.strictEquals(finalized, 0)
          yield* Deferred.succeed(resumeCleanup, undefined)
          Assert.strictEquals(acquired, 2)
          Assert.strictEquals(finalized, 1)
          Assert.strictEquals(references.length, 1)
          yield* collectGarbage
          Assert.isUndefined(control.deref())
          Assert.isUndefined(references[0].deref())
          Assert.strictEquals(pool.state.items.size, 1)
        }))

      it.effect("releases resources after shutdown while the pool remains reachable", () =>
        Effect.gen(function*() {
          const references: Array<WeakRef<object>> = []
          const control = new WeakRef({})
          let finalized = 0
          const scope = yield* Scope.fork(yield* Effect.scope)
          const pool = yield* Pool.makeWithTTL({
            acquire: Effect.acquireRelease(
              Effect.sync(() => ({})),
              () =>
                Effect.sync(() => {
                  finalized++
                })
            ),
            min: 1,
            max: 2,
            timeToLive: "1 hour"
          }).pipe(Scope.provide(scope))
          yield* Pool.use(pool, (value) =>
            Effect.sync(() => {
              references.push(new WeakRef(value))
            }))
          yield* Scope.close(scope, Exit.void)
          Assert.strictEquals(finalized, 1)
          Assert.strictEquals(references.length, 1)
          yield* collectGarbage
          Assert.isUndefined(control.deref())
          Assert.isUndefined(references[0].deref())
          Assert.strictEquals(pool.state.items.size, 0)
        }))
    }
  )

  it.effect("invalidating a busy item waits for its last lease and finalizes once", () =>
    Effect.gen(function*() {
      const finalized: Array<number> = []
      let acquired = 0
      yield* Effect.scoped(Effect.gen(function*() {
        const pool = yield* Pool.makeWithTTL({
          acquire: Effect.acquireRelease(
            Effect.sync(() => ++acquired),
            (value) =>
              Effect.sync(() => {
                finalized.push(value)
              })
          ),
          min: 1,
          max: 2,
          concurrency: 2,
          timeToLive: "1 hour"
        })
        const first = yield* Scope.fork(yield* Effect.scope)
        const second = yield* Scope.fork(yield* Effect.scope)
        const value = yield* Scope.provide(Pool.get(pool), first)
        Assert.strictEquals(yield* Scope.provide(Pool.get(pool), second), value)
        yield* Pool.invalidate(pool, value)
        Assert.equals(finalized, [])
        yield* Scope.close(first, Exit.void)
        Assert.equals(finalized, [])
        yield* Scope.close(second, Exit.void)
        Assert.equals(finalized, [value])
        Assert.strictEquals(yield* Effect.scoped(Pool.get(pool)), 2)
      }))
      Assert.equals(finalized, [1, 2])
    }))

  for (const [removal, removed] of [["no", undefined], ["middle", 2], ["tail", 3]] as const) {
    it.effect(`usage TTL preserves FIFO retirement and minimum size after ${removal} removal`, () =>
      Effect.gen(function*() {
        let acquired = 0
        const finalized: Array<number> = []
        const pool = yield* Pool.makeWithTTL({
          acquire: Effect.acquireRelease(
            Effect.sync(() => ++acquired),
            (value) =>
              Effect.sync(() => {
                finalized.push(value)
              })
          ),
          min: 1,
          max: 3,
          timeToLive: "1 second"
        })
        yield* Effect.scoped(Effect.gen(function*() {
          for (let i = 0; i < 3; i++) yield* Pool.get(pool)
          Assert.strictEquals(acquired, 3)
        }))
        if (removed !== undefined) {
          yield* Pool.invalidate(pool, removed)
          Assert.equals(finalized, [removed])
          yield* Effect.scoped(Effect.gen(function*() {
            for (let i = 0; i < 3; i++) yield* Pool.get(pool)
            Assert.strictEquals(acquired, 4)
          }))
        }
        const expected = removed === undefined ? [1, 2] : [removed, ...[1, 2, 3].filter((n) => n !== removed)]
        yield* TestClock.adjust("1 second")
        Assert.equals(finalized, expected)
        yield* TestClock.adjust("5 seconds")
        Assert.equals(finalized, expected)
        Assert.strictEquals(pool.state.items.size, 1)
        Assert.strictEquals(yield* Effect.scoped(Pool.get(pool)), removed === undefined ? 3 : 4)
        if (removed !== undefined) {
          yield* Effect.scoped(Effect.gen(function*() {
            for (let i = 0; i < 3; i++) yield* Pool.get(pool)
            Assert.strictEquals(acquired, 6)
          }))
          yield* TestClock.adjust("1 second")
          Assert.equals(finalized, [...expected, 4, 5])
          Assert.strictEquals(pool.state.items.size, 1)
          Assert.strictEquals(yield* Effect.scoped(Pool.get(pool)), 6)
        }
      }))
  }

  describe("stats", () => {
    it.effect("counts an acquisition that outlives its interrupted borrower", () =>
      Effect.gen(function*() {
        const started = yield* Deferred.make<void>()
        const gate = yield* Deferred.make<void>()
        const pool = yield* Pool.makeWithTTL({
          acquire: Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(gate)),
          min: 0,
          max: 2,
          timeToLive: "1 minute"
        })
        const fiber = yield* Effect.scoped(Pool.get(pool)).pipe(Effect.forkChild({ startImmediately: true }))
        yield* Deferred.await(started)
        const waiting = yield* Pool.stats(pool)
        yield* Fiber.interrupt(fiber)
        const interrupted = yield* Pool.stats(pool)
        yield* Deferred.succeed(gate, undefined)
        const completed = yield* Effect.andThen(Effect.yieldNow, Pool.stats(pool)).pipe(
          Effect.repeat({ until: (stats) => stats.idle === 1 })
        )
        Assert.equals([waiting, interrupted, completed], [
          { idle: 0, used: 0, acquiring: 1, pending: 1, min: 0, max: 2 },
          { idle: 0, used: 0, acquiring: 1, pending: 0, min: 0, max: 2 },
          { idle: 1, used: 0, acquiring: 0, pending: 0, min: 0, max: 2 }
        ])
      }))

    it.effect("stops counting a pre-warming acquisition when the pool scope closes", () =>
      Effect.gen(function*() {
        const started = yield* Deferred.make<void>()
        const scope = yield* Scope.fork(yield* Effect.scope)
        const pool = yield* Pool.make({
          acquire: Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
          size: 1
        }).pipe(Scope.provide(scope))
        yield* Deferred.await(started)
        const acquiring = yield* Pool.stats(pool)
        yield* Scope.close(scope, Exit.void)
        Assert.equals([acquiring, yield* Pool.stats(pool)], [
          { idle: 0, used: 0, acquiring: 1, pending: 0, min: 1, max: 1 },
          { idle: 0, used: 0, acquiring: 0, pending: 0, min: 1, max: 1 }
        ])
      }))

    it.effect("counts leased items rather than borrowers, and parked waiters as pending", () =>
      Effect.gen(function*() {
        let acquired = 0
        const pool = yield* Pool.make({ acquire: Effect.sync(() => ++acquired), size: 2, concurrency: 2 })
        yield* waitUntil(() => acquired === 2)
        Assert.equals(yield* Pool.stats(pool), { idle: 2, used: 0, acquiring: 0, pending: 0, min: 2, max: 2 })

        const leases = yield* Scope.fork(yield* Effect.scope)
        yield* Scope.provide(Pool.get(pool), leases)
        yield* Scope.provide(Pool.get(pool), leases)
        Assert.equals(yield* Pool.stats(pool), { idle: 1, used: 1, acquiring: 0, pending: 0, min: 2, max: 2 })
        yield* Scope.provide(Pool.get(pool), leases)
        yield* Scope.provide(Pool.get(pool), leases)
        Assert.equals(yield* Pool.stats(pool), { idle: 0, used: 2, acquiring: 0, pending: 0, min: 2, max: 2 })

        const waiter = yield* Scope.fork(yield* Effect.scope)
        const fiber = yield* Scope.provide(Pool.get(pool), waiter).pipe(Effect.forkChild({ startImmediately: true }))
        Assert.equals(yield* Pool.stats(pool), { idle: 0, used: 2, acquiring: 0, pending: 1, min: 2, max: 2 })

        yield* Scope.close(leases, Exit.void)
        yield* Fiber.join(fiber)
        Assert.equals(yield* Pool.stats(pool), { idle: 1, used: 1, acquiring: 0, pending: 0, min: 2, max: 2 })
        yield* Scope.close(waiter, Exit.void)
      }))

    it.effect("counts a reserved item as used after its borrowers return", () =>
      Effect.gen(function*() {
        const pool = yield* Pool.make({ acquire: Effect.succeed("resource"), size: 1, concurrency: 2 })
        const lease = yield* Scope.fork(yield* Effect.scope)
        const reservation = yield* Scope.fork(yield* Effect.scope)
        yield* Scope.provide(Pool.get(pool), lease)
        yield* Scope.provide(Pool.reserve(pool, "resource"), reservation)
        yield* Scope.close(lease, Exit.void)
        Assert.equals(yield* Pool.stats(pool), { idle: 0, used: 1, acquiring: 0, pending: 0, min: 1, max: 1 })
        yield* Scope.close(reservation, Exit.void)
        Assert.equals(yield* Pool.stats(pool), { idle: 1, used: 0, acquiring: 0, pending: 0, min: 1, max: 1 })
      }))

    it.effect("counts an invalidated item as used until its last borrower returns", () =>
      Effect.gen(function*() {
        let acquired = 0
        const pool = yield* Pool.make({ acquire: Effect.sync(() => ++acquired), size: 1 })
        const lease = yield* Scope.fork(yield* Effect.scope)
        const item = yield* Scope.provide(Pool.get(pool), lease)
        yield* Pool.invalidate(pool, item)
        yield* waitUntil(() => acquired === 2)
        // The invalidated session is still open, so both count against `max`.
        Assert.equals(yield* Pool.stats(pool), { idle: 1, used: 1, acquiring: 0, pending: 0, min: 1, max: 1 })
        yield* Scope.close(lease, Exit.void)
        Assert.equals(yield* Pool.stats(pool), { idle: 1, used: 0, acquiring: 0, pending: 0, min: 1, max: 1 })
      }))

    it.effect("does not count failed acquisitions", () =>
      Effect.gen(function*() {
        let attempts = 0
        const pool = yield* Pool.make({
          acquire: Effect.suspend(() => ++attempts === 2 ? Effect.fail("boom") : Effect.succeed(attempts)),
          size: 2
        })
        yield* waitUntil(() => pool.state.items.size === 2)
        Assert.equals(yield* Pool.stats(pool), { idle: 1, used: 0, acquiring: 0, pending: 0, min: 2, max: 2 })
      }))
  })
})
