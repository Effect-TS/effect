import { assert, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as sharedWork from "effect/internal/sharedWork"
import * as Scheduler from "effect/Scheduler"
import * as Scope from "effect/Scope"

const make = (scope: Scope.Scope) =>
  sharedWork.make<number, string>({ scope, closed: Exit.fail("closed"), onExit() {} })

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

it.live("starts one run, and one replacement, when callers yield at every step", () =>
  Effect.gen(function*() {
    const shared = make(yield* Effect.scope)
    let runs = 0
    const work = Effect.suspend(() => Effect.as(Effect.sleep(100), ++runs))
    const callers = Effect.all(Array.from({ length: 3 }, () => shared.run(work)), { concurrency: "unbounded" }).pipe(
      Effect.provideService(Scheduler.MaxOpsBeforeYield, 1)
    )
    assert.deepStrictEqual(yield* callers, [1, 1, 1])

    yield* startStalled(shared.run(Effect.never))
    assert.deepStrictEqual(yield* callers, [2, 2, 2])
  }))

it.effect("does not start work on a closed scope", () =>
  Effect.gen(function*() {
    const scope = yield* Scope.make()
    yield* Scope.close(scope, Exit.void)
    let runs = 0
    const exit = yield* Effect.exit(make(scope).run(Effect.sync(() => ++runs)))
    assert.deepStrictEqual(exit, Exit.fail("closed"))
    assert.strictEqual(runs, 0)
  }))

it.live("interrupts a replaced run that is still alive when the scope closes", () =>
  Effect.gen(function*() {
    const scope = yield* Scope.make()
    const shared = make(scope)
    const stalled = yield* startStalled(shared.run(Effect.never))
    assert.strictEqual(yield* shared.run(Effect.succeed(1)), 1)
    stalled.tick()
    yield* Scope.close(scope, Exit.void)
    assert.deepStrictEqual(yield* Fiber.await(stalled.fiber), Exit.fail("closed"))
  }))
