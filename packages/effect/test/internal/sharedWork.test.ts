import { assert, it } from "@effect/vitest"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as sharedWork from "effect/internal/sharedWork"
import * as Scheduler from "effect/Scheduler"
import * as Scope from "effect/Scope"

// Starts a run whose timers never fire, like those of a Workers request that
// has ended. Returns its fiber and the function that ticks it.
const startStalled = (effect: Effect.Effect<number, string>) =>
  Effect.sync(() => {
    const setInterval = globalThis.setInterval
    let tick: (() => void) | undefined
    globalThis.setInterval = ((f: () => void) => {
      tick ??= f
      return 0
    }) as any
    const fiber = Effect.runFork(effect)
    globalThis.setInterval = setInterval
    return { fiber, tick: () => tick!() }
  })

it.effect("keeps shared work running when a waiter is interrupted, and refuses closed scopes", () =>
  Effect.gen(function*() {
    const scope = yield* Scope.make()
    const shared = sharedWork.make<number, string>({ scope, closed: Exit.fail("closed"), onExit() {} })
    const started = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    let runs = 0
    const work = Effect.gen(function*() {
      runs++
      yield* Deferred.succeed(started, undefined)
      yield* Deferred.await(release)
      return runs
    })

    const first = yield* Effect.forkChild(shared.run(work))
    yield* Deferred.await(started)
    yield* Fiber.interrupt(first)
    const second = yield* Effect.forkChild(shared.run(work))
    yield* Effect.yieldNow
    yield* Deferred.succeed(release, undefined)
    assert.strictEqual(yield* Fiber.join(second), 1)
    assert.strictEqual(runs, 1)

    yield* Scope.close(scope, Exit.void)
    assert.deepStrictEqual(yield* Effect.exit(shared.run(Effect.sync(() => ++runs))), Exit.fail("closed"))
    assert.strictEqual(runs, 1)
  }))

it.live("starts one run and one replacement under forced yields, and cleans up a live replaced run", () =>
  Effect.gen(function*() {
    const scope = yield* Scope.make()
    const exits: Array<Exit.Exit<number, string>> = []
    const shared = sharedWork.make<number, string>({
      scope,
      closed: Exit.fail("closed"),
      onExit: (exit) => exits.push(exit)
    })
    let runs = 0
    const work = Effect.suspend(() => Effect.as(Effect.sleep(100), ++runs))
    const callers = Effect.all(Array.from({ length: 3 }, () => shared.run(work)), { concurrency: "unbounded" }).pipe(
      Effect.provideService(Scheduler.MaxOpsBeforeYield, 1)
    )
    assert.deepStrictEqual(yield* callers, [1, 1, 1])

    const stalled = yield* startStalled(shared.run(Effect.never))
    assert.deepStrictEqual(yield* callers, [2, 2, 2])

    stalled.tick()
    yield* Scope.close(scope, Exit.void)
    assert.deepStrictEqual(yield* Fiber.await(stalled.fiber), Exit.fail("closed"))
    assert.deepStrictEqual(exits, [Exit.succeed(1), Exit.succeed(2)])
  }))
