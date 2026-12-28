import * as Cause from "../../Cause.ts"
import * as Clock from "../../Clock.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as Fiber from "../../Fiber.ts"
import * as Queue from "../../Queue.ts"
import * as Scheduler from "../../Scheduler.ts"
import * as Scope from "../../Scope.ts"
import * as Supervisor from "../../Supervisor.ts"
import type * as TestClock from "../TestClock.ts"
import * as Outcome from "./checkOutcome.ts"
import type { Schedule } from "./checkRecipe.ts"

export type Stop = "Stalled" | "Steps" | "External" | "StaleSchedule"

export interface Plan {
  readonly choices: ReadonlyArray<number>
  readonly replay: Schedule | undefined
  readonly steps: Array<readonly [number, number]>
  readonly limit: number
  choice: number
}

// Actor releases can register more sleeps after the last scheduling decision.
// Drain them both when cancelling a phase and when closing the scenario scope.
const drain = Effect.fnUntraced(function*(clock: TestClock.TestClock, release: Effect.Effect<void>) {
  const closing = yield* Effect.forkChild(release, { startImmediately: true, uninterruptible: "inherit" })
  while (!closing.pollUnsafe()) {
    const next = clock.stateUnsafe().sleeps[0]?.[0]
    if (next !== undefined && Number.isFinite(next)) yield* clock.setTime(next)
    else yield* Effect.yieldNow
  }
  yield* Outcome.at(Fiber.join(closing), "Cleanup")
})

export const scoped = <A, R>(clock: TestClock.TestClock, body: Effect.Effect<A, never, R>) =>
  Effect.acquireUseRelease(
    Scope.make(),
    (scope) => Scope.provide(body, scope),
    (scope, exit) => drain(clock, Scope.close(scope, exit))
  )

// A dispatcher belongs to one logical actor. Nothing here changes the
// scheduler of the test, its timeout, the clock driver or other checks.
export const drive = Effect.fnUntraced(function*<R>(
  plan: Plan,
  clock: TestClock.TestClock,
  actors: ReadonlyArray<{ readonly id: number; readonly body: Effect.Effect<void, never, R> }>
): Effect.fn.Return<Stop | undefined, never, R> {
  const live = new Set<Fiber.Fiber<unknown, unknown>>()
  const roots = new Map<number, Fiber.Fiber<void>>()
  const queues = new Map<number, Array<() => void>>()
  const host = yield* Effect.withFiber((fiber) => Effect.succeed(fiber.currentDispatcher))
  const dispatchers = new Set<Scheduler.SchedulerDispatcher>()
  let closed = false
  let external = false
  const supervisor: Supervisor.Supervisor = {
    onStart: (fiber, parent) => {
      if (parent && live.has(parent)) external = true
      live.add(fiber)
    },
    onEnd: (fiber) => {
      live.delete(fiber)
    },
    onBlock: (_, target) => {
      // Queues notify takers on their allocating dispatcher. Waiting on one
      // from outside this phase cannot be replayed by the logical driver.
      if (target === undefined || (Queue.isQueue(target) && !dispatchers.has(target.dispatcher))) external = true
    },
    onUnblock: () => {}
  }

  const play = Effect.gen(function*(): Effect.fn.Return<Stop | undefined, never, R> {
    for (const actor of actors) {
      const queue: Array<() => void> = []
      queues.set(actor.id, queue)
      const dispatcher: Scheduler.SchedulerDispatcher = {
        scheduleTask: (task, priority) => {
          if (closed) host.scheduleTask(task, priority)
          else queue.push(task)
        },
        flush: () => {
          external = true
        }
      }
      dispatchers.add(dispatcher)
      const scheduler: Scheduler.Scheduler = {
        executionMode: "async",
        shouldYield: (fiber) => fiber.currentOpCount >= fiber.cache.maxOpsBeforeYield,
        makeDispatcher: () => dispatcher
      }
      const root = yield* Effect.forkDetach(actor.body).pipe(
        Effect.provideService(Scheduler.Scheduler, scheduler),
        Effect.provideService(Clock.Clock, clock),
        Effect.updateService(Supervisor.Supervisor, (s) => s ? Supervisor.combine(s, supervisor) : supervisor)
      )
      roots.set(actor.id, root)
    }
    while (true) {
      if (external) return "External"
      const ready: Array<number> = []
      let mask = 0
      for (const [id, fiber] of roots) {
        const exit = fiber.pollUnsafe()
        if (exit) {
          if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause)
          roots.delete(id)
        }
      }
      if (!roots.size) return
      // A shared queue may notify its remaining taker through the dispatcher
      // of an actor which has already returned.
      for (const [id, queue] of queues) {
        if (queue.length) {
          ready.push(id)
          mask |= 1 << id
        }
      }
      const index = plan.steps.length
      const expected = plan.replay?.steps[index]
      if (plan.replay && (!expected || mask !== expected[0])) return "StaleSchedule"
      if (index >= plan.limit) return "Steps"
      if (mask === 0) {
        const next = clock.stateUnsafe().sleeps[0]?.[0]
        if (next === undefined || !Number.isFinite(next)) return expected ? "StaleSchedule" : "Stalled"
        if (expected && next !== expected[1]) return "StaleSchedule"
        plan.steps.push([0, next])
        yield* clock.setTime(next)
      } else {
        // Consume a generated choice only when there is a genuine alternative.
        // An empty suffix deterministically prefers the first runnable actor.
        const selected = ready.length === 1 ? ready[0] : ready[(plan.choices[plan.choice++] ?? 0) % ready.length]
        if (expected && selected !== expected[1]) return "StaleSchedule"
        plan.steps.push([mask, selected])
        queues.get(selected)!.shift()!()
      }
      if ((index & 15) === 15) yield* Effect.yieldNow
    }
  })
  return yield* Effect.ensuring(
    play,
    Effect.gen(function*() {
      // Cancellation and finalizers must keep making progress after the driver
      // stops. Forward any pending yields, including uninterruptible cleanup.
      closed = true
      for (const queue of queues.values()) for (const task of queue) host.scheduleTask(task, 0)
      if (!live.size) return
      const defects: Array<Cause.Die> = []
      while (live.size) {
        const pending = Array.from(live)
        yield* drain(clock, Fiber.interruptAll(pending))
        for (const fiber of pending) {
          const exit = fiber.pollUnsafe()
          if (exit && Exit.isFailure(exit)) {
            for (const reason of exit.cause.reasons) {
              if (Cause.isDieReason(reason)) defects.push(reason)
            }
          }
        }
      }
      if (defects.length) return yield* Effect.failCause(Outcome.mark(Cause.fromReasons<never>(defects), "Cleanup"))
    })
  )
})
