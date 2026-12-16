import { describe, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Latch, Semaphore } from "effect"
import * as Scheduler from "effect/Scheduler"
import { Assert } from "effect/testing"

describe("Latch", () => {
  it("isLatch accepts a Latch and rejects a Semaphore", () => {
    Assert.isTrue(Latch.isLatch(Latch.makeUnsafe()))
    Assert.isFalse(Latch.isLatch(Semaphore.makeUnsafe(1)))
  })

  it.effect("release wakes current waiters and keeps the latch closed", () =>
    Effect.gen(function*() {
      const latch = yield* Latch.make(false)
      const waiter = yield* Effect.forkChild(
        Latch.await(latch),
        { startImmediately: true }
      )

      Assert.isUndefined(waiter.pollUnsafe())

      yield* latch.release
      yield* Effect.yieldNow
      yield* Effect.yieldNow

      Assert.defined(waiter.pollUnsafe())
    }))

  it.effect("isOpen reflects the state of the latch", () =>
    Effect.gen(function*() {
      const latch = yield* Latch.make(false)

      Assert.isFalse(latch.isOpen())

      yield* latch.open
      yield* Effect.yieldNow

      Assert.isTrue(latch.isOpen())
    }))

  it.effect("open then close does not resume waiters registered after close", () =>
    Effect.gen(function*() {
      const latch = Latch.makeUnsafe(false)
      const before = yield* Effect.forkChild(
        Latch.await(latch),
        { startImmediately: true }
      )

      yield* latch.open
      yield* latch.close
      const after = yield* Effect.forkChild(
        Latch.await(latch),
        { startImmediately: true }
      )

      yield* Effect.yieldNow
      yield* Effect.yieldNow

      Assert.defined(before.pollUnsafe())
      Assert.isUndefined(after.pollUnsafe())
    }))

  it.effect("release while a flush is pending covers the new waiters", () =>
    Effect.gen(function*() {
      const latch = yield* Latch.make(false)
      const tasks: Array<() => void> = []
      const scheduler: Scheduler.Scheduler = {
        executionMode: "async",
        makeDispatcher() {
          return {
            scheduleTask(task, _priority) {
              tasks.push(task)
            },
            flush() {
            }
          }
        },
        shouldYield: () => false
      }

      const first = yield* Effect.forkChild(
        Latch.await(latch),
        { startImmediately: true }
      )
      yield* latch.release.pipe(Effect.provideService(Scheduler.Scheduler, scheduler))
      Assert.strictEquals(tasks.length, 1)

      const second = yield* Effect.forkChild(
        Latch.await(latch),
        { startImmediately: true }
      )
      yield* latch.release.pipe(Effect.provideService(Scheduler.Scheduler, scheduler))
      Assert.strictEquals(tasks.length, 1)

      tasks.shift()!()
      yield* Fiber.join(first)
      yield* Fiber.join(second)
      Assert.isFalse(latch.isOpen())
    }))

  it.effect("release does not resume waiters registered after the release", () =>
    Effect.gen(function*() {
      const latch = yield* Latch.make(false)
      const covered = yield* Effect.forkChild(
        Latch.await(latch),
        { startImmediately: true }
      )

      yield* latch.release
      const late = yield* Effect.forkChild(
        Latch.await(latch),
        { startImmediately: true }
      )

      yield* Effect.yieldNow
      yield* Effect.yieldNow

      Assert.defined(covered.pollUnsafe())
      Assert.isUndefined(late.pollUnsafe())
    }))

  it.effect("openUnsafe does not resume waiters registered after a reentrant close", () =>
    Effect.gen(function*() {
      const latch = Latch.makeUnsafe(false)
      const tasks: Array<() => void> = []
      const scheduler: Scheduler.Scheduler = {
        executionMode: "async",
        makeDispatcher() {
          return {
            scheduleTask(task, _priority) {
              tasks.push(task)
            },
            flush() {
            }
          }
        },
        shouldYield: () => false
      }

      let second: Fiber.Fiber<void> | undefined
      yield* Effect.forkChild(
        Effect.gen(function*() {
          yield* Latch.await(latch)
          latch.closeUnsafe()
          second = yield* Effect.forkChild(Latch.await(latch), { startImmediately: true })
          return yield* Effect.never
        }),
        { startImmediately: true }
      )

      yield* latch.release.pipe(Effect.provideService(Scheduler.Scheduler, scheduler))
      latch.openUnsafe()
      Assert.isUndefined(second!.pollUnsafe())
      Assert.strictEquals(tasks.length, 1)
      tasks.shift()!()
      Assert.isUndefined(second!.pollUnsafe())
    }))

  it.effect("interrupting a waiter removes it from a pending flush", () =>
    Effect.gen(function*() {
      const latch = yield* Latch.make(false)
      const tasks: Array<() => void> = []
      const scheduler: Scheduler.Scheduler = {
        executionMode: "async",
        makeDispatcher() {
          return {
            scheduleTask(task, _priority) {
              tasks.push(task)
            },
            flush() {
            }
          }
        },
        shouldYield: () => false
      }

      const resumed: Array<string> = []
      const waiter = yield* Effect.forkChild(
        Effect.gen(function*() {
          yield* Latch.await(latch)
          resumed.push("waiter")
        }),
        { startImmediately: true }
      )

      yield* latch.release.pipe(Effect.provideService(Scheduler.Scheduler, scheduler))
      Assert.strictEquals(tasks.length, 1)

      yield* Fiber.interrupt(waiter)
      const exit = yield* Fiber.await(waiter)
      Assert.isTrue(Exit.hasInterrupts(exit))

      tasks.shift()!()
      Assert.equals(resumed, [])
      Assert.isFalse(latch.isOpen())
    }))

  it.effect("await is interruptible and cleans up interrupted waiters", () =>
    Effect.gen(function*() {
      const latch = yield* Latch.make(false)
      const tasks: Array<() => void> = []
      const scheduler: Scheduler.Scheduler = {
        executionMode: "async",
        makeDispatcher() {
          return {
            scheduleTask(task, _priority) {
              tasks.push(task)
            },
            flush() {
            }
          }
        },
        shouldYield: () => false
      }
      const resumed: Array<string> = []
      const interrupted = yield* Effect.forkChild(
        Effect.gen(function*() {
          yield* Latch.await(latch)
          resumed.push("interrupted")
        }),
        { startImmediately: true }
      )

      Assert.isUndefined(interrupted.pollUnsafe())

      yield* Fiber.interrupt(interrupted)
      const exit = yield* Fiber.await(interrupted)
      Assert.isTrue(Exit.hasInterrupts(exit))

      yield* latch.release.pipe(Effect.provideService(Scheduler.Scheduler, scheduler))
      Assert.strictEquals(tasks.length, 0)

      const live = yield* Effect.forkChild(
        Effect.gen(function*() {
          yield* Latch.await(latch)
          resumed.push("live")
        }),
        { startImmediately: true }
      )

      Assert.isUndefined(live.pollUnsafe())

      yield* latch.release.pipe(Effect.provideService(Scheduler.Scheduler, scheduler))
      Assert.strictEquals(tasks.length, 1)
      Assert.isUndefined(live.pollUnsafe())

      tasks.shift()!()
      yield* Fiber.join(live)

      Assert.equals(resumed, ["live"])
      Assert.isFalse(latch.isOpen())
    }))
})
