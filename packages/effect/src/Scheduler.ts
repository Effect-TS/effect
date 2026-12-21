/**
 * Controls how runnable Effect fiber tasks are dispatched.
 *
 * A scheduler decides how tasks are queued, when queued tasks run, and when a
 * fiber should pause so other work can continue. This module includes the
 * scheduler service reference, the default `MixedScheduler`, dispatcher types
 * for queued tasks, and references for tuning or disabling automatic scheduler
 * yields.
 *
 * @stability stable
 * @since 2.0.0
 */
import * as Context from "./Context.ts"
import type { Effect } from "./Effect.ts"
import type * as Fiber from "./Fiber.ts"
import {
  defaultMaxOpsBeforeYield,
  defaultPreventSchedulerYield,
  MaxOpsBeforeYieldKey,
  PreventSchedulerYieldKey,
  SchedulerKey
} from "./internal/fiberCachedKeys.ts"

/**
 * A scheduler manages the execution of Effect fibers by controlling when queued
 * tasks run.
 *
 * **When to use**
 *
 * Use to define or provide custom runtime scheduling behavior for Effect fibers.
 *
 * **Details**
 *
 * A scheduler determines the execution mode, schedules tasks with different
 * priorities, and decides when fibers should yield control after consuming
 * their operation budget.
 *
 * @stability stable
 * @category services
 * @since 2.0.0
 */
export interface Scheduler {
  readonly executionMode: "sync" | "async"
  shouldYield(fiber: Fiber.Fiber<unknown, unknown>): boolean
  makeDispatcher(): SchedulerDispatcher
}

/**
 * Runtime type identifier of a `ParkingScheduler`.
 *
 * **Details**
 *
 * A scheduler with this property is a `ParkingScheduler`. Set it to the same
 * value, as a property of the scheduler, to implement one.
 *
 * @stability unstable
 * @category type IDs
 * @since 4.2.0
 */
export const ParkingSchedulerTypeId = "~effect/Scheduler/ParkingScheduler"

/**
 * A `Scheduler` that also decides where its fibers resume.
 *
 * **When to use**
 *
 * Use to resume fibers in a runtime with its own rules for where code may run,
 * such as Cloudflare Workers, where a fiber has to resume in the request that
 * owns it.
 *
 * **Details**
 *
 * A fiber parks when it stops running with more to do: it suspended, or it was
 * forked and its start is scheduled. It calls `park` where it stops, and
 * passes every effect that would make it run again to `resume`: the result it
 * waited for, its start, or an interrupt. The scheduler keeps what it needs in
 * between. A fiber of a scheduler without `ParkingSchedulerTypeId` runs where
 * it is resumed, and neither is called.
 *
 * **Gotchas**
 *
 * - A fiber that `resume` never runs cannot complete or be interrupted.
 * - An interrupt requested before `resume` runs a woken fiber still interrupts
 *   it, so the effect it was woken with may never be delivered.
 * - When `Fiber.setContext` gives another scheduler to a fiber that is
 *   suspended or has not started, `resume` is still called for the next run
 *   of the fiber, which uses the new scheduler from that run on.
 * - A scheduler that wraps another one forwards `park` and `resume` only if
 *   `isParkingScheduler` accepts the wrapped scheduler.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface ParkingScheduler extends Scheduler {
  /**
   * Marks the scheduler as a `ParkingScheduler`.
   *
   * @stability unstable
   * @since 4.2.0
   */
  readonly [ParkingSchedulerTypeId]: typeof ParkingSchedulerTypeId
  /**
   * Called where a fiber parks.
   *
   * @stability unstable
   * @since 4.2.0
   */
  park(fiber: ParkedFiber): void
  /**
   * Called with each effect that would make a fiber run again. Runs a parked
   * fiber once, with the first effect it is given, and any other fiber
   * immediately, by calling `fiber.run(effect)`.
   *
   * @stability unstable
   * @since 4.2.0
   */
  resume(fiber: ParkedFiber, effect: Effect<unknown, unknown>): void
}

/**
 * A fiber, as a `ParkingScheduler` sees it.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface ParkedFiber extends Fiber.Fiber<unknown, unknown> {
  /**
   * Runs the fiber synchronously until it parks again or exits.
   *
   * @stability unstable
   * @since 4.2.0
   */
  run(effect: Effect<unknown, unknown>): void
}

/**
 * Checks whether a `Scheduler` is a `ParkingScheduler`, by its
 * `ParkingSchedulerTypeId`.
 *
 * **When to use**
 *
 * Use to forward `park` and `resume` from a scheduler that wraps another one.
 *
 * @stability unstable
 * @category guards
 * @since 4.2.0
 */
export const isParkingScheduler = (scheduler: Scheduler): scheduler is ParkingScheduler =>
  ParkingSchedulerTypeId in scheduler

/**
 * A dispatcher created by a `Scheduler` for enqueuing tasks and forcing queued
 * tasks to run.
 *
 * **When to use**
 *
 * Use when implementing or testing scheduler-created dispatchers that enqueue
 * prioritized runtime tasks and flush queued work deterministically.
 *
 * **Details**
 *
 * `scheduleTask` queues a task with a priority. `flush` drains pending work
 * synchronously, which is useful when callers need deterministic completion of
 * already scheduled tasks. Lower priority numbers run first, and equal
 * priorities run in FIFO order.
 *
 * @stability stable
 * @category models
 * @since 4.0.0
 */
export interface SchedulerDispatcher {
  scheduleTask(task: () => void, priority: number): void
  flush(): void
}

let defaultScheduler: Scheduler | undefined

/**
 * The scheduler of fibers whose context provides none. `Scheduler` resolves to
 * the same instance, so a fiber and `Context.get` agree on the scheduler in use.
 *
 * @internal
 */
export const getDefaultScheduler = (): Scheduler => (defaultScheduler ??= new MixedScheduler())

/**
 * Context reference for the scheduler used by the Effect runtime.
 *
 * **When to use**
 *
 * Use when you need to replace scheduling behavior globally in tests or runtime
 * setup, such as forcing deterministic task dispatch.
 *
 * **Details**
 *
 * The default value creates a `MixedScheduler`. Provide this service to
 * customize execution mode, task dispatching, or yield behavior.
 *
 * @stability stable
 * @category services
 * @since 2.0.0
 */
export const Scheduler: Context.Reference<Scheduler> = Context.shareDefaultValue(
  Context.Reference<Scheduler>(SchedulerKey, {
    defaultValue: () => new MixedScheduler()
  }),
  getDefaultScheduler
)

const setMicrotask = (f: () => void) => {
  let cancelled = false
  Promise.resolve().then(() => {
    if (!cancelled) f()
  })
  return (): void => {
    cancelled = true
  }
}

type TaskScheduler = { readonly postTask: (task: () => void) => unknown }

// Browsers clamp nested `setTimeout(f, 0)` calls to 4ms, so a fiber that
// yields repeatedly would wait that long on every yield. The Prioritized Task
// Scheduling API queues an unclamped task, in FIFO order with other tasks of
// the same priority.
const postTask = (scheduler: TaskScheduler, f: () => void) => {
  let cancelled = false
  scheduler.postTask(() => {
    if (cancelled) return
    try {
      f()
    } catch (error) {
      // A throw here would reject the promise `postTask` returns and be
      // reported as an unhandled rejection. Rethrow it from a timer, so it is
      // an uncaught error as it is with `setTimeout`.
      setTimeout(() => {
        throw error
      }, 0)
    }
  })
  return (): void => {
    cancelled = true
  }
}

let channel: TaskScheduler | undefined

const makeChannel = (): TaskScheduler => {
  const tasks: Array<() => void> = []
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => tasks.shift()!()
  return {
    postTask(task) {
      port2.postMessage(0)
      tasks.push(task)
    }
  }
}

const setTimer: (f: () => void) => () => void =
  typeof (globalThis as { setImmediate?: unknown }).setImmediate === "function"
    ? (f) => {
      // @ts-ignore
      const timer = globalThis.setImmediate(f)
      // @ts-ignore
      return (): void => globalThis.clearImmediate(timer)
    }
    : (f) => {
      const scheduler = (globalThis as { scheduler?: Partial<TaskScheduler> }).scheduler
      if (typeof scheduler?.postTask === "function") return postTask(scheduler as TaskScheduler, f)
      // Pages and dedicated workers have `onmessage`; Cloudflare Workers do not, and
      // stay on timers, which are unclamped there and throw in global scope to
      // trigger the microtask fallback in `setImmediate` below.
      if ("onmessage" in globalThis && typeof MessageChannel === "function") {
        return postTask(channel ??= makeChannel(), f)
      }
      const timer = setTimeout(f, 0)
      return (): void => clearTimeout(timer)
    }

/**
 * Schedules `f` for the next macrotask and returns a cancellation function.
 *
 * Falls back to a microtask if the host rejects timer setup, as Cloudflare
 * Workers can at module load.
 *
 * @internal
 */
export const setImmediate = (f: () => void): () => void => {
  try {
    return setTimer(f)
  } catch {
    return setMicrotask(f)
  }
}

/**
 * Provides a scheduler implementation that batches queued tasks and dispatches them by
 * priority.
 *
 * **When to use**
 *
 * Use when you need the default runtime scheduler directly, including a
 * scheduler that batches queued work by priority and preserves FIFO order within
 * each priority.
 *
 * **Details**
 *
 * `MixedScheduler` supports synchronous and asynchronous execution modes, uses
 * operation counts to decide when fibers should yield, and is the default
 * scheduler implementation.
 *
 * **Gotchas**
 *
 * On Cloudflare Workers, request-owned scheduler timers can be discarded,
 * leaving shared fibers suspended, and async contexts cannot be resumed from
 * another request. Use `CloudflareScheduler` from `@effect/platform-cloudflare`
 * for the whole application; it resumes each fiber in the request that owns
 * it.
 *
 * @stability stable
 * @category models
 * @since 2.0.0
 */
export class MixedScheduler implements Scheduler {
  readonly executionMode: "sync" | "async"
  readonly setImmediate: (f: () => void) => () => void

  constructor(
    executionMode: "sync" | "async" = "async",
    setImmediateFn?: (f: () => void) => () => void
  ) {
    this.executionMode = executionMode
    this.setImmediate = setImmediateFn ?? (executionMode === "sync" ? setMicrotask : setImmediate)
  }

  /**
   * Returns whether the fiber has reached its operation budget and should yield.
   *
   * **When to use**
   *
   * Use to decide whether a fiber should yield after consuming its current
   * operation budget.
   *
   * @since 2.0.0
   */
  shouldYield(fiber: Fiber.Fiber<unknown, unknown>) {
    return fiber.currentOpCount >= fiber.cache.maxOpsBeforeYield
  }

  /**
   * Creates a dispatcher that schedules work through this scheduler.
   *
   * **When to use**
   *
   * Use when you need a standalone dispatcher from a scheduler instance, for
   * example in tests that enqueue tasks and then flush them deterministically.
   *
   * @since 4.0.0
   */
  makeDispatcher() {
    return new MixedSchedulerDispatcher(this.setImmediate)
  }
}

class MixedSchedulerDispatcher implements SchedulerDispatcher {
  // Sorted by priority, each bucket holding its tasks in FIFO order
  private buckets: Array<[priority: number, tasks: Array<() => void>]> = []
  private running: (() => void) | undefined = undefined
  readonly setImmediate: (f: () => void) => () => void

  constructor(setImmediateFn: (f: () => void) => () => void) {
    this.setImmediate = setImmediateFn
  }

  /**
   * @since 2.0.0
   */
  scheduleTask(task: () => void, priority: number) {
    const buckets = this.buckets
    let index = 0
    while (index < buckets.length && buckets[index][0] < priority) index++
    if (index === buckets.length) {
      buckets.push([priority, [task]])
    } else if (buckets[index][0] === priority) {
      buckets[index][1].push(task)
    } else {
      buckets.splice(index, 0, [priority, [task]])
    }
    this.running ??= this.setImmediate(this.afterScheduled)
  }

  /**
   * @since 2.0.0
   */
  afterScheduled = () => {
    this.running = undefined
    this.runTasks()
  }

  /**
   * @since 2.0.0
   */
  runTasks() {
    const buckets = this.buckets
    this.buckets = []
    for (let i = 0; i < buckets.length; i++) {
      const toRun = buckets[i][1]
      for (let j = 0; j < toRun.length; j++) {
        toRun[j]()
      }
    }
  }

  /**
   * @since 2.0.0
   */
  flush() {
    while (this.buckets.length > 0) {
      this.running?.()
      this.running = undefined
      this.runTasks()
    }
  }
}

/**
 * Context reference that controls the maximum number of operations a fiber
 * can perform before yielding control back to the scheduler.
 *
 * **When to use**
 *
 * Use to tune scheduler fairness for CPU-bound fibers by changing the scheduler
 * operation budget that triggers a yield.
 *
 * **Details**
 *
 * The default value is `2048` operations, which balances performance and
 * fairness by helping prevent long-running fibers from monopolizing the
 * execution thread.
 *
 * @see {@link PreventSchedulerYield} for bypassing scheduler yield checks entirely rather than tuning the operation budget
 *
 * @stability stable
 * @category services
 * @since 4.0.0
 */
export const MaxOpsBeforeYield = Context.Reference<number>(MaxOpsBeforeYieldKey, {
  defaultValue: () => defaultMaxOpsBeforeYield
})

/**
 * Context reference that controls whether the runtime should bypass scheduler
 * yield checks. When set to `true`, the fiber run loop won't call
 * `Scheduler.shouldYield`.
 *
 * **When to use**
 *
 * Use to bypass scheduler yield checks for controlled runtime workloads where
 * cooperative yielding should be disabled.
 *
 * **Gotchas**
 *
 * Setting this reference to `true` can let long-running fibers monopolize the
 * JavaScript thread.
 *
 * @see {@link MaxOpsBeforeYield} for tuning yield frequency without disabling yield checks
 * @see {@link Scheduler} for providing custom scheduler yield behavior
 *
 * @stability stable
 * @category services
 * @since 4.0.0
 */
export const PreventSchedulerYield = Context.Reference<boolean>(PreventSchedulerYieldKey, {
  defaultValue: () => defaultPreventSchedulerYield
})
