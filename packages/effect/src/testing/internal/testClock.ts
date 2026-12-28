import * as Arr from "../../Array.ts"
import * as Clock from "../../Clock.ts"
import * as Console from "../../Console.ts"
import * as Context from "../../Context.ts"
import * as Data from "../../Data.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Fiber from "../../Fiber.ts"
import { NodeInspectSymbol } from "../../Inspectable.ts"
import * as Latch from "../../Latch.ts"
import * as Scheduler from "../../Scheduler.ts"
import type * as Scope from "../../Scope.ts"
import * as Semaphore from "../../Semaphore.ts"
import * as Supervisor from "../../Supervisor.ts"
import type { TestClock } from "../TestClock.ts"

/**
 * The warning message that will be displayed if a test is using time but is
 * not advancing the `TestClock`.
 */
const warningMessage = "A test is using time, but is not advancing the test " +
  "clock, which may result in the test hanging. Use TestClock.adjust to " +
  "manually advance the time."

/**
 * The warning message that will be displayed if a fiber woken by the
 * `TestClock` does not suspend within the warning delay.
 */
const busyWarningMessage = "A fiber woken by the test clock is still running " +
  "without suspending, so the test clock stopped waiting for it. Sleeps it " +
  "starts later may be scheduled relative to a later time."

/**
 * The live clock of each `TestClock`, so a `TestClock` constructed while
 * another one is the current clock uses the outer clock's live clock instead
 * of the outer `TestClock`, which only advances when adjusted.
 */
const liveClocks = new WeakMap<Clock.Clock, Clock.Clock>()

interface WakeTracker {
  pending: number
  onIdle: (() => void) | undefined
}

const defaultOptions: Required<TestClock.Options> = {
  warningDelay: "1 second"
}

const nanosPerMilli = BigInt(1_000_000)

const millisToNanos = (millis: number): bigint => {
  const wholeMillis = Math.floor(millis)
  const fractionalNanos = Math.floor((millis - wholeMillis) * 1_000_000)
  return BigInt(wholeMillis) * nanosPerMilli + BigInt(fractionalNanos)
}

interface SleepEntry {
  readonly timestamp: number
  readonly latch: Latch.Latch
}

class TestClockImpl implements TestClock {
  readonly config: Required<TestClock.Options>
  readonly liveClock: Clock.Clock
  readonly liveConsole: Console.Console
  readonly scheduler: TrackingScheduler
  // Sorted by descending timestamp, so `pop` wakes the earliest sleep first
  readonly sleeps: Array<SleepEntry> = []
  private warningSemaphore: Semaphore.Semaphore | undefined
  private runSemaphore: Semaphore.Semaphore | undefined
  currentTimestamp = 0
  currentWallNanos = BigInt(0)
  currentMonotonicNanos = BigInt(0)
  warningState: WarningState = WarningState.Start()
  /**
   * Tasks scheduled while waking a sleeper, and tasks scheduled by those tasks,
   * are counted by that wake's tracker so `run` can wait for the woken fiber,
   * and any fibers it resumes or forks, to suspend before checking the next
   * sleep.
   */
  currentTracker: WakeTracker | undefined = undefined

  constructor(options: TestClock.Options | undefined, context: Context.Context<never>) {
    this.config = { ...defaultOptions, ...options }
    const currentClock = Context.get(context, Clock.Clock)
    this.liveClock = liveClocks.get(currentClock) ?? currentClock
    this.liveConsole = Context.get(context, Console.Console)
    this.scheduler = new TrackingScheduler(this, Context.get(context, Scheduler.Scheduler))
  }

  // The `TestClock` methods are own arrow functions, so they still work when
  // detached from the clock or copied with a spread.

  readonly stateUnsafe = (): TestClock.State => {
    // `sleeps` is kept latest first
    const pending = this.sleeps.map((entry): [number, Latch.Latch] => [entry.timestamp, entry.latch]).reverse()
    return { timestamp: this.currentTimestamp, sleeps: pending }
  }

  readonly currentTimeMillisUnsafe = (): number => this.currentTimestamp
  readonly currentTimeNanosUnsafe = (): bigint => this.currentWallNanos
  readonly monotonicTimeNanosUnsafe = (): bigint => this.currentMonotonicNanos
  readonly currentTimeMillis = Effect.sync(this.currentTimeMillisUnsafe)
  readonly currentTimeNanos = Effect.sync(this.currentTimeNanosUnsafe)
  readonly monotonicTimeNanos = Effect.sync(this.monotonicTimeNanosUnsafe)

  readonly withLive = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, Clock.Clock, this.liveClock)

  readonly sleep = (duration: Duration.Duration): Effect.Effect<void> =>
    Effect.suspend(() => {
      const end = this.currentTimestamp + Duration.toMillis(duration)
      if (end <= this.currentTimestamp) return Effect.void
      const sleeps = this.sleeps
      return Effect.acquireUseRelease(
        Effect.sync(() => {
          const entry = { timestamp: end, latch: Latch.makeUnsafe() }
          // Insert before entries with an equal timestamp, so they wake in
          // registration order
          let low = 0
          let high = sleeps.length
          while (low < high) {
            const mid = (low + high) >>> 1
            if (sleeps[mid].timestamp > end) low = mid + 1
            else high = mid
          }
          sleeps.splice(low, 0, entry)
          return entry
        }),
        (entry) => Effect.andThen(this.warningStart, entry.latch.await),
        (entry) =>
          Effect.sync(() => {
            // The entry is already gone if `run` popped it
            const index = sleeps.indexOf(entry)
            if (index !== -1) sleeps.splice(index, 1)
          })
      )
    })

  readonly adjust = (input: Duration.Input): Effect.Effect<void> => {
    const duration = Duration.fromInputUnsafe(input)
    const millis = Duration.toMillis(duration)
    const nanos = Number.isFinite(millis) ? Duration.toNanosUnsafe(duration) : undefined
    return Effect.andThen(Effect.suspend(this.warningDone), this.run((timestamp) => timestamp + millis, nanos))
  }

  readonly setTime = (timestamp: number): Effect.Effect<void> =>
    Effect.andThen(Effect.suspend(this.warningDone), this.run(() => timestamp))

  /**
   * Forks a fiber that will display a warning message if a test is using time
   * but is not advancing the `TestClock`.
   */
  private get warningStart(): Effect.Effect<void> {
    if (this.warningState._tag === "Done") return Effect.void
    const semaphore = this.warningSemaphore ??= Semaphore.makeUnsafe(1)
    return semaphore.withPermit(
      Effect.suspend(() => {
        if (this.warningState._tag !== "Start") return Effect.void
        return Effect.logWarning(warningMessage).pipe(
          Effect.provideService(Console.Console, this.liveConsole),
          Effect.delay(this.config.warningDelay),
          this.withLive,
          // Child fibers are interruptible by default; preserve the caller's mask.
          Effect.forkChild,
          // A test's Supervisor must not see the warning timer as a pending wait
          Effect.provideService(Supervisor.Supervisor, undefined),
          Effect.flatMap((fiber) =>
            Effect.sync(() => {
              this.warningState = WarningState.Pending({ fiber })
            })
          )
        )
      })
    )
  }

  /**
   * Cancels the warning message that is displayed if a test is using time but
   * is not advancing the `TestClock`.
   */
  readonly warningDone = (): Effect.Effect<void> => {
    // Until the first positive sleep there is no concurrent warning to cancel.
    // Check at execution time, since an adjustment can precede a sleep.
    if (this.warningSemaphore === undefined) {
      this.warningState = WarningState.Done()
      return Effect.void
    }
    return this.warningSemaphore.withPermit(
      Effect.suspend(() => {
        const state = this.warningState
        if (state._tag === "Pending") {
          return Fiber.interrupt(state.fiber).pipe(
            Effect.andThen(Effect.sync(() => {
              this.warningState = WarningState.Done()
            }))
          )
        }
        this.warningState = WarningState.Done()
        return Effect.void
      })
    )
  }

  runTracked(tracker: WakeTracker, f: () => void): void {
    const previous = this.currentTracker
    this.currentTracker = tracker
    try {
      f()
    } finally {
      this.currentTracker = previous
    }
  }

  wake(latch: Latch.Latch): Effect.Effect<void> {
    return Effect.suspend(() => {
      const tracker: WakeTracker = { pending: 0, onIdle: undefined }
      this.runTracked(tracker, () => latch.openUnsafe())
      if (tracker.pending === 0) return Effect.yieldNow
      return Effect.callback<void>((resume) => {
        if (tracker.pending === 0) return resume(Effect.void)
        tracker.onIdle = () => resume(Effect.void)
        return Effect.sync(() => {
          tracker.onIdle = undefined
        })
      }).pipe(
        Effect.timeoutOrElse({
          duration: this.config.warningDelay,
          orElse: () => Effect.provideService(Effect.logWarning(busyWarningMessage), Console.Console, this.liveConsole)
        }),
        this.withLive,
        Effect.andThen(Effect.yieldNow)
      )
    })
  }

  advanceTo(timestamp: number): void {
    const deltaMillis = timestamp - this.currentTimestamp
    if (deltaMillis > 0 && Number.isFinite(deltaMillis)) {
      this.currentMonotonicNanos += BigInt(Math.round(deltaMillis * 1_000_000))
    }
    if (Number.isFinite(timestamp)) {
      this.currentWallNanos = millisToNanos(timestamp)
    }
    this.currentTimestamp = timestamp
  }

  run(step: (currentTimestamp: number) => number, adjustmentNanos?: bigint): Effect.Effect<void> {
    const semaphore = this.runSemaphore ??= Semaphore.makeUnsafe(1)
    return semaphore.withPermit(runBody.call(this, step, adjustmentNanos))
  }

  // Hides the internal state, which is circular and holds bigints. Own fields,
  // so a spread copy keeps them too.
  readonly toJSON = testClockToJSON
  readonly [NodeInspectSymbol] = testClockToJSON
}

function testClockToJSON(this: TestClockImpl): unknown {
  return { _id: "TestClock", currentTimeMillis: this.currentTimeMillisUnsafe() }
}

// Each evaluation still starts a fresh child and waits for its yield.
// A previously forked sleeper can register before we read the queue.
const awaitScheduled = Effect.flatMap(Effect.forkChild(Effect.yieldNow), Fiber.await)

const runBody = Effect.fnUntraced(function*(
  this: TestClockImpl,
  step: (currentTimestamp: number) => number,
  adjustmentNanos?: bigint
) {
  yield* awaitScheduled
  const initialWallNanos = this.currentWallNanos
  const initialMonotonicNanos = this.currentMonotonicNanos
  const endTimestamp = step(this.currentTimestamp)
  const sleeps = this.sleeps
  while (Arr.isArrayNonEmpty(sleeps)) {
    if (Arr.lastNonEmpty(sleeps).timestamp > endTimestamp) break
    const entry = sleeps.pop()!
    this.advanceTo(entry.timestamp)
    yield* this.wake(entry.latch)
  }
  if (adjustmentNanos === undefined || !Number.isFinite(endTimestamp)) {
    this.advanceTo(endTimestamp)
    return
  }
  // An adjustment already has the exact delta. Converting the final
  // millisecond timestamp back to nanos would round and then overwrite it.
  this.currentTimestamp = endTimestamp
  this.currentWallNanos = initialWallNanos + adjustmentNanos
  if (adjustmentNanos > BigInt(0)) this.currentMonotonicNanos = initialMonotonicNanos + adjustmentNanos
})

class TrackingScheduler implements Scheduler.Scheduler {
  readonly clock: TestClockImpl
  readonly parent: Scheduler.Scheduler
  readonly executionMode: Scheduler.Scheduler["executionMode"]
  declare readonly [Scheduler.ParkingSchedulerTypeId]?: typeof Scheduler.ParkingSchedulerTypeId
  constructor(clock: TestClockImpl, parent: Scheduler.Scheduler) {
    this.clock = clock
    this.parent = parent
    this.executionMode = parent.executionMode
    // Parks fibers only if the parent does, so they keep the default otherwise
    if (Scheduler.isParkingScheduler(parent)) {
      this[Scheduler.ParkingSchedulerTypeId] = Scheduler.ParkingSchedulerTypeId
    }
  }
  park(fiber: Scheduler.ParkedFiber): void {
    ;(this.parent as Scheduler.ParkingScheduler).park(fiber)
  }
  resume(fiber: Scheduler.ParkedFiber, effect: Effect.Effect<unknown, unknown>): void {
    ;(this.parent as Scheduler.ParkingScheduler).resume(fiber, effect)
  }
  shouldYield(fiber: Fiber.Fiber<unknown, unknown>): boolean {
    return this.parent.shouldYield(fiber)
  }
  makeDispatcher(): Scheduler.SchedulerDispatcher {
    const clock = this.clock
    const dispatcher = this.parent.makeDispatcher()
    return {
      scheduleTask(task, priority) {
        const tracker = clock.currentTracker
        if (tracker === undefined) {
          return dispatcher.scheduleTask(task, priority)
        }
        tracker.pending++
        dispatcher.scheduleTask(() => {
          try {
            clock.runTracked(tracker, task)
          } finally {
            if (--tracker.pending === 0) tracker.onIdle?.()
          }
        }, priority)
      },
      flush() {
        dispatcher.flush()
      }
    }
  }
}

const makeImpl = Effect.fnUntraced(function*(
  options?: TestClock.Options
) {
  const testClock = new TestClockImpl(options, yield* Effect.context<never>())
  // The finalizer callback is already deferred. When there was no sleep,
  // it returns Effect.void without reinstalling the captured service context.
  yield* Effect.addFinalizer(testClock.warningDone)
  liveClocks.set(testClock, testClock.liveClock)
  return testClock
})

export const make: (options?: TestClock.Options) => Effect.Effect<TestClock, never, Scope.Scope> = makeImpl

// The executor may append the other attempt services before building the Context.
export const makeServiceMap = (options?: TestClock.Options) =>
  Effect.map(makeImpl(options), (clock) =>
    new Map<string, unknown>()
      .set(Clock.Clock.key, clock)
      .set(Scheduler.Scheduler.key, clock.scheduler))

export const makeContext = (options?: TestClock.Options) =>
  Effect.map(makeServiceMap(options), (services) => Context.makeUnsafe(services))

/**
 * `WarningState` describes the state of the warning message that is displayed
 * if a test is using time but is not advancing the `TestClock`.
 *
 * The possible states are:
 *   - `Start` if a test has not used time yet
 *   - `Pending` if a test has used time but has not adjusted the `TestClock`
 *   - `Done` if a test has adjusted the `TestClock` or the warning message
 *     has already been displayed.
 */
type WarningState = Data.TaggedEnum<{
  /**
   * The `WarningState` which indicates that a test has not yet used time.
   */
  readonly Start: {}
  /**
   * The `WarningState` which indicates that a test has used time but has not
   * adjusted the `TestClock`.
   *
   * The `Pending` state also includes a reference to the fiber that will
   * display the warning message.
   */
  readonly Pending: {
    readonly fiber: Fiber.Fiber<void, unknown>
  }
  /**
   * The `WarningState` which indicates that a test has used time, or that the
   * warning message has already been displayed.
   */
  readonly Done: {}
}>
const WarningState = Data.taggedEnum<WarningState>()
