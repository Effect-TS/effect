/**
 * Tracks live fibers, their parents and waits, lifecycle events, and defects
 * from fibers that ended without an observed waiter.
 *
 * A `FiberDiagnostics` is a {@link Supervisor.Supervisor}. Install it with
 * `Effect.withSupervisor` around `main` to observe the main fiber and its
 * descendants. Then use:
 *
 * - {@link snapshot} to inspect live fibers in start order.
 * - {@link stats} to count fibers by state and observed lifecycle events.
 * - {@link watch} to report quiet periods.
 * - {@link settle} before checking which fibers a region left running.
 * - {@link unjoinedDefects} to inspect defects from fibers without waiters.
 *
 * Snapshots contain fibers and wait primitives; callers decide how to render
 * them. A fiber's `id` matches its log entries. Its `context` holds
 * `Effect.fn` frames (`References.CurrentStackFrame`), spans and log
 * annotations. Wait primitives may describe themselves through `toJSON`
 * (see `Inspectable`).
 *
 * **Reading a stall**
 *
 * {@link watch} reports that no observed fiber started, blocked, unblocked
 * or ended for at least `quietFor` of real time. A quiet period does not prove
 * a deadlock. Interpret the snapshot passed to `onStall`:
 *
 * | Snapshot once quiet | Interpretation |
 * |:--|:--|
 * | Any fiber `Running` | At least one fiber is not waiting. Computation and repeated yields may produce no lifecycle events. |
 * | None `Running`, some `Pending` | At least one fiber is waiting on an external operation, such as I/O, a live timer or a promise. It may still finish. |
 * | All `Blocked` | Fibers are waiting on known primitives. External callbacks or scheduled wake-ups may still unblock them. |
 *
 * For example: a `Stream.callback` producer or a `setTimeout` completing a
 * `Deferred` can unblock a fiber. A `Queue` or `Semaphore` wake-up may also
 * be scheduled already. Under `TestClock`, check `blockedOn` for a sleep
 * latch that needs the test clock to advance.
 *
 * **Example** (Listing the fibers of a program on a signal)
 *
 * ```ts
 * import { Context, Effect, Fiber, FiberDiagnostics, Formatter, References } from "effect"
 *
 * declare const main: Effect.Effect<void>
 *
 * const doing = (entry: FiberDiagnostics.FiberState): string => {
 *   switch (entry._tag) {
 *     case "Running":
 *       return "running"
 *     case "Pending":
 *       return "waits outside the program"
 *     case "Blocked":
 *       return Fiber.isFiber(entry.blockedOn)
 *         ? `waits for #${entry.blockedOn.id}`
 *         : `waits on ${Formatter.format(entry.blockedOn)}`
 *   }
 * }
 *
 * const describe = (entry: FiberDiagnostics.FiberState) => {
 *   const name = Context.get(entry.fiber.context, References.CurrentStackFrame)?.name ?? "unnamed"
 *   return `#${entry.fiber.id} ${name}: ${doing(entry)}`
 * }
 *
 * const diagnostics = FiberDiagnostics.makeUnsafe()
 * process.on("SIGUSR2", () => {
 *   console.error(FiberDiagnostics.snapshotUnsafe(diagnostics).map(describe).join("\n"))
 * })
 * Effect.runFork(Effect.withSupervisor(main, diagnostics))
 * ```
 *
 * **Gotchas**
 *
 * - It holds every live fiber, and so what each one waits on, until the
 *   fiber ends. A fiber blocked forever stays in {@link snapshot}, even when
 *   nothing else refers to it.
 * - A fiber's defect counts as unjoined when it ends with at least one `Die`
 *   and no observed fiber was blocked on it at that moment (`Fiber.join`,
 *   `await`, `joinAll`, `awaitAll`, `race`, or a concurrent `forEach`). Typed
 *   failures and interrupts never count.
 * - A join after the fiber died returns its stored exit without blocking, so
 *   it isn't seen and that defect is still listed. Waiting is also not
 *   handling: a fiber that was awaited and whose exit was then ignored is not
 *   listed.
 * - A defect in the region's own fiber is listed when its waiter is outside
 *   the observed region. Pass `{ except: exit.cause }` to
 *   {@link unjoinedDefects} to exclude defects already in the result.
 * - By default, the most recent 100 unjoined defects are retained. Each holds
 *   `fiberId` and `cause`. Reads do not clear the entries. Set `trackDefects`
 *   to `false` to skip retention.
 *
 * @stability experimental
 * @since 4.2.1
 */
import * as Cause from "./Cause.ts"
import * as Duration from "./Duration.ts"
import * as Effect from "./Effect.ts"
import * as Equal from "./Equal.ts"
import type * as Exit from "./Exit.ts"
import type * as Fiber from "./Fiber.ts"
import { dual } from "./Function.ts"
import * as Hash from "./Hash.ts"
import type * as Inspectable from "./Inspectable.ts"
import { PipeInspectableProto } from "./internal/core.ts"
import { monotonicNowNanos } from "./internal/effect.ts"
import type { Pipeable } from "./Pipeable.ts"
import * as Predicate from "./Predicate.ts"
import { setImmediate } from "./Scheduler.ts"
import type * as Scope from "./Scope.ts"
import type * as Supervisor from "./Supervisor.ts"

const TypeId = "~effect/FiberDiagnostics"

// -------------------------------------------------------------------------------------
// models
// -------------------------------------------------------------------------------------

/**
 * A Supervisor that keeps track of the fibers it sees. Read it with
 * {@link snapshot}, {@link stats} and {@link unjoinedDefects}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface FiberDiagnostics extends Supervisor.Supervisor, Pipeable, Inspectable.Inspectable {
  readonly [TypeId]: typeof TypeId
}

/**
 * A live fiber and what it is doing.
 *
 * **Details**
 *
 * Every state carries the `fiber` and its `parent`: the fiber that forked
 * it, when this `FiberDiagnostics` sees that fiber too.
 *
 * - {@link Running}: not waiting.
 * - {@link Blocked}: blocked on a `blockedOn` wait primitive such as a fiber,
 *   a Queue or a Deferred.
 * - {@link Pending}: waits for an untracked external operation to settle
 *   (I/O, a live timer, a promise).
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export type FiberState = Running | Blocked | Pending

/**
 * A live fiber that is not waiting. See {@link FiberState}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Running {
  readonly _tag: "Running"
  readonly fiber: Fiber.Fiber<unknown, unknown>
  readonly parent: Fiber.Fiber<unknown, unknown> | undefined
}

/**
 * A live fiber blocked on a known wait primitive.
 *
 * **Details**
 *
 * `blockedOn` is what it waits on, as the `Supervisor` module describes: a
 * fiber, a collection of fibers, a Queue, a Deferred, `Effect.never` and so
 * on.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Blocked {
  readonly _tag: "Blocked"
  readonly fiber: Fiber.Fiber<unknown, unknown>
  readonly parent: Fiber.Fiber<unknown, unknown> | undefined
  readonly blockedOn: object
}

/**
 * A live fiber waiting for an untracked external operation to settle: I/O,
 * a live timer, a promise. See {@link FiberState}.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Pending {
  readonly _tag: "Pending"
  readonly fiber: Fiber.Fiber<unknown, unknown>
  readonly parent: Fiber.Fiber<unknown, unknown> | undefined
}

/**
 * Counts of the fibers a {@link FiberDiagnostics} sees.
 *
 * **Details**
 *
 * - `started`: fibers started so far.
 * - `changes`: observed lifecycle events so far (start, block, unblock, end).
 * - `running`: live {@link Running} fibers.
 * - `blocked`: live {@link Blocked} fibers.
 * - `pending`: live {@link Pending} fibers.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Stats {
  readonly started: number
  readonly changes: number
  readonly running: number
  readonly blocked: number
  readonly pending: number
}

/**
 * The failure cause of a fiber that died with at least one defect while no
 * fiber a {@link FiberDiagnostics} sees was waiting on it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface UnjoinedDefect {
  readonly fiberId: number
  readonly cause: Cause.Cause<unknown>
}

// -------------------------------------------------------------------------------------
// guards
// -------------------------------------------------------------------------------------

/**
 * Checks whether a value is a {@link FiberDiagnostics}.
 *
 * @stability experimental
 * @category guards
 * @since 4.2.1
 */
export const isFiberDiagnostics = (u: unknown): u is FiberDiagnostics => Predicate.hasProperty(u, TypeId)

// -------------------------------------------------------------------------------------
// constructors
// -------------------------------------------------------------------------------------

type AnyFiber = Fiber.Fiber<unknown, unknown>

interface LiveRecord {
  readonly parent: AnyFiber | undefined
  _tag: FiberState["_tag"]
  blockedOn: object | undefined
}

interface FiberDiagnosticsImpl extends FiberDiagnostics {
  // in start order
  readonly live: Map<AnyFiber, LiveRecord>
  readonly defects: Array<UnjoinedDefect> | undefined
  started: number
  changes: number
}

const maxDefects = 100

const isAwaited = (live: Map<AnyFiber, LiveRecord>, fiber: AnyFiber): boolean => {
  for (const record of live.values()) {
    const blockedOn = record.blockedOn
    if (blockedOn === undefined) continue
    if (blockedOn === fiber) return true
    if (blockedOn instanceof Set) {
      if (blockedOn.has(fiber)) return true
    } else if (Array.isArray(blockedOn) && blockedOn.includes(fiber)) {
      return true
    }
  }
  return false
}

const Proto = {
  [TypeId]: TypeId,
  ...PipeInspectableProto,
  // A tracker is itself, whatever it tracks: comparing a fiber's context
  // must not walk the fibers it holds
  [Equal.symbol](this: FiberDiagnostics, that: unknown): boolean {
    return this === that
  },
  [Hash.symbol](this: FiberDiagnostics): number {
    return Hash.random(this)
  },
  toJSON(this: FiberDiagnostics) {
    return { _id: "FiberDiagnostics", ...statsUnsafe(this) }
  },
  onStart(this: FiberDiagnosticsImpl, fiber: AnyFiber, parent: AnyFiber | undefined) {
    // An observed parent is still live when it forks.
    const seen = parent !== undefined && this.live.has(parent)
    this.live.set(fiber, { parent: seen ? parent : undefined, _tag: "Running", blockedOn: undefined })
    this.started++
    this.changes++
  },
  onEnd(this: FiberDiagnosticsImpl, fiber: AnyFiber, exit: Exit.Exit<unknown, unknown>) {
    if (!this.live.delete(fiber)) return
    this.changes++
    if (
      this.defects === undefined || exit._tag === "Success" || !Cause.hasDies(exit.cause) || isAwaited(this.live, fiber)
    ) return
    if (this.defects.length === maxDefects) this.defects.shift()
    this.defects.push({ fiberId: fiber.id, cause: exit.cause })
  },
  onBlock(this: FiberDiagnosticsImpl, fiber: AnyFiber, blockedOn: object | undefined) {
    const record = this.live.get(fiber)
    if (record === undefined) return
    record._tag = blockedOn === undefined ? "Pending" : "Blocked"
    record.blockedOn = blockedOn
    this.changes++
  },
  onUnblock(this: FiberDiagnosticsImpl, fiber: AnyFiber) {
    const record = this.live.get(fiber)
    if (record === undefined || record._tag === "Running") return
    record._tag = "Running"
    record.blockedOn = undefined
    this.changes++
  }
}

/**
 * Creates a {@link FiberDiagnostics}, to install like any Supervisor.
 *
 * **When to use**
 *
 * Use when no Effect runs yet, for example to install it around `main`.
 * Inside an Effect, use {@link make}.
 *
 * **Details**
 *
 * Set `trackDefects` to `false` when only live fibers and counts are needed.
 * In that mode completed defects are not retained and `unjoinedDefects` returns an empty array.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const makeUnsafe = (options?: { readonly trackDefects?: boolean | undefined }): FiberDiagnostics => {
  const self = Object.create(Proto)
  self.live = new Map()
  self.defects = options?.trackDefects === false ? undefined : []
  self.started = 0
  self.changes = 0
  return self
}

/**
 * Creates a {@link FiberDiagnostics}, to install like any Supervisor.
 *
 * **Details**
 *
 * Set `trackDefects` to `false` when only live fibers and counts are needed.
 * In that mode completed defects are not retained and `unjoinedDefects` returns an empty array.
 *
 * **Example** (Finding the fibers a region left running)
 *
 * ```ts import.meta.vitest
 * import { Effect, FiberDiagnostics } from "effect"
 *
 * const program = Effect.gen(function*() {
 *   const diagnostics = yield* FiberDiagnostics.make()
 *   yield* Effect.withSupervisor(Effect.forkDetach(Effect.never), diagnostics)
 *   yield* FiberDiagnostics.settle(diagnostics)
 *   return (yield* FiberDiagnostics.snapshot(diagnostics)).length
 * })
 *
 * await Effect.runPromise(program) // => 1
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const make = (options?: { readonly trackDefects?: boolean | undefined }): Effect.Effect<FiberDiagnostics> =>
  Effect.sync(() => makeUnsafe(options))

// -------------------------------------------------------------------------------------
// getters
// -------------------------------------------------------------------------------------

const impl = (self: FiberDiagnostics): FiberDiagnosticsImpl => self as FiberDiagnosticsImpl

/**
 * Returns the current live fibers and their states in start order.
 *
 * **When to use**
 *
 * Use when an Effect can't run: in a signal handler, a timer, or the
 * callback of a stuck program. Elsewhere, use {@link snapshot}.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.1
 */
export const snapshotUnsafe = (self: FiberDiagnostics): ReadonlyArray<FiberState> => {
  const states: Array<FiberState> = []
  for (const [fiber, { _tag, blockedOn, parent }] of impl(self).live) {
    states.push(_tag === "Blocked" ? { _tag, fiber, parent, blockedOn: blockedOn! } : { _tag, fiber, parent })
  }
  return states
}

/**
 * Reads live fibers and their states in start order when executed.
 * See {@link FiberState}.
 *
 * **Example** (Finding what a fiber waits on)
 *
 * ```ts import.meta.vitest
 * import { Effect, FiberDiagnostics, Queue } from "effect"
 *
 * const program = Effect.gen(function*() {
 *   const diagnostics = yield* FiberDiagnostics.make()
 *   const queue = yield* Queue.make<number>()
 *   yield* Effect.withSupervisor(Effect.forkDetach(Queue.take(queue)), diagnostics)
 *   yield* Effect.yieldNow
 *   const [taker] = yield* FiberDiagnostics.snapshot(diagnostics)
 *   return taker._tag === "Blocked" && taker.blockedOn === queue
 * })
 *
 * await Effect.runPromise(program) // => true
 * ```
 *
 * @stability experimental
 * @category getters
 * @since 4.2.1
 */
export const snapshot = (self: FiberDiagnostics): Effect.Effect<ReadonlyArray<FiberState>> =>
  Effect.sync(() => snapshotUnsafe(self))

/**
 * Returns the current fiber and lifecycle event counts. See {@link Stats}.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.1
 */
export const statsUnsafe = (self: FiberDiagnostics): Stats => {
  const { changes, live, started } = impl(self)
  const counts = { Running: 0, Blocked: 0, Pending: 0 }
  for (const record of live.values()) counts[record._tag]++
  return { started, changes, running: counts.Running, blocked: counts.Blocked, pending: counts.Pending }
}

/**
 * Reads fiber and lifecycle event counts when executed. See {@link Stats}.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.1
 */
export const stats = (self: FiberDiagnostics): Effect.Effect<Stats> => Effect.sync(() => statsUnsafe(self))

/**
 * Returns up to 100 recent causes from fibers that ended with defects
 * while no observed fiber was waiting on them.
 *
 * **Details**
 *
 * Each entry holds the fiber's `fiberId` and full `cause` (suitable for
 * `Cause.pretty`). `except` drops entries whose defects are all present in
 * the given cause, for example the exit of the main fiber, which has its own
 * report. Reads do not clear the list. A join after the fiber died isn't seen
 * (see the module documentation).
 *
 * @stability experimental
 * @category getters
 * @since 4.2.1
 */
export const unjoinedDefectsUnsafe: {
  (options?: { readonly except?: Cause.Cause<unknown> | undefined }): (
    self: FiberDiagnostics
  ) => ReadonlyArray<UnjoinedDefect>
  (
    self: FiberDiagnostics,
    options?: { readonly except?: Cause.Cause<unknown> | undefined }
  ): ReadonlyArray<UnjoinedDefect>
} = dual((args) => isFiberDiagnostics(args[0]), (
  self: FiberDiagnostics,
  options?: { readonly except?: Cause.Cause<unknown> | undefined }
): ReadonlyArray<UnjoinedDefect> => {
  const defects = impl(self).defects
  if (defects === undefined) return []
  if (options?.except === undefined) return defects.slice()
  const held = new Set<unknown>()
  for (const reason of options.except.reasons) if (Cause.isDieReason(reason)) held.add(reason.defect)
  return defects.filter((entry) =>
    entry.cause.reasons.some((reason) => Cause.isDieReason(reason) && !held.has(reason.defect))
  )
})

/**
 * The causes of fibers that died with at least one defect while no fiber it
 * sees was waiting on them. See {@link unjoinedDefectsUnsafe}.
 *
 * **Example** (Finding a defect nobody joined)
 *
 * ```ts import.meta.vitest
 * import { Cause, Effect, FiberDiagnostics } from "effect"
 *
 * const program = Effect.gen(function*() {
 *   const diagnostics = yield* FiberDiagnostics.make()
 *   yield* Effect.withSupervisor(Effect.forkDetach(Effect.die("boom")), diagnostics)
 *   yield* FiberDiagnostics.settle(diagnostics)
 *   const defects = yield* FiberDiagnostics.unjoinedDefects(diagnostics)
 *   return defects.map((entry) => Cause.squash(entry.cause))
 * })
 *
 * await Effect.runPromise(program) // => ["boom"]
 * ```
 *
 * @stability experimental
 * @category getters
 * @since 4.2.1
 */
export const unjoinedDefects: {
  (options?: { readonly except?: Cause.Cause<unknown> | undefined }): (
    self: FiberDiagnostics
  ) => Effect.Effect<ReadonlyArray<UnjoinedDefect>>
  (
    self: FiberDiagnostics,
    options?: { readonly except?: Cause.Cause<unknown> | undefined }
  ): Effect.Effect<ReadonlyArray<UnjoinedDefect>>
} = dual((args) => isFiberDiagnostics(args[0]), (
  self: FiberDiagnostics,
  options?: { readonly except?: Cause.Cause<unknown> | undefined }
): Effect.Effect<ReadonlyArray<UnjoinedDefect>> => Effect.sync(() => unjoinedDefectsUnsafe(self, options)))

// -------------------------------------------------------------------------------------
// waiting
// -------------------------------------------------------------------------------------

// Uses the default scheduler's task queue and microtask fallback.
const nextTurn = Effect.callback<void>((resume) => Effect.sync(setImmediate(() => resume(Effect.void))))

const allBlocked = (live: Map<AnyFiber, LiveRecord>): boolean => {
  for (const record of live.values()) if (record._tag !== "Blocked") return false
  return true
}

/**
 * Gives finishing fibers up to 10 scheduler turns before checking for fibers
 * a region left running, and returns whether they settled.
 *
 * **Details**
 *
 * Returns `true` when no observed fibers remain, or after a turn with no
 * lifecycle changes and all remaining fibers {@link Blocked}. Otherwise, it
 * returns `false` after 10 turns: fibers are still {@link Running},
 * {@link Pending} or changing state.
 *
 * Each turn waits for a macrotask. On hosts that reject timer setup, such as
 * Cloudflare Workers at module load, it waits for a microtask instead.
 *
 * To wait longer for {@link Pending} fibers, repeat until it returns `true`
 * and bound the loop with `Effect.timeout`. In a test that uses `TestClock`,
 * apply `TestClock.withLive` to the loop so the timeout runs in real time.
 *
 * **Gotchas**
 *
 * - `true` does not prove that no external work is left. A fiber waiting on a
 *   `Deferred` that a `setTimeout` completes is {@link Blocked}.
 * - A fiber that stays {@link Pending} by design, such as a `Stream.callback`
 *   producer, keeps the result `false`.
 * - Call it from a fiber that `self` does not observe. An observed caller sees
 *   itself as unsettled, so the result is always `false`.
 * - Do not repeat it where timer setup is rejected: a loop of microtasks can
 *   keep the timeout from firing.
 *
 * **Example** (Waiting for pending fibers up to a time limit)
 *
 * ```ts import.meta.vitest
 * import { Effect, FiberDiagnostics } from "effect"
 *
 * const program = Effect.gen(function*() {
 *   const diagnostics = yield* FiberDiagnostics.make()
 *   const io = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 50)))
 *   yield* Effect.withSupervisor(Effect.forkDetach(io), diagnostics)
 *   yield* FiberDiagnostics.settle(diagnostics).pipe(
 *     Effect.repeat({ until: (settled) => settled }),
 *     Effect.timeout("5 seconds")
 *   )
 *   return (yield* FiberDiagnostics.snapshot(diagnostics)).length
 * })
 *
 * await Effect.runPromise(program) // => 0
 * ```
 *
 * @stability experimental
 * @category waiting
 * @since 4.2.1
 */
export const settle: (self: FiberDiagnostics) => Effect.Effect<boolean> = Effect.fnUntraced(
  function*(self: FiberDiagnostics) {
    const tracker = impl(self)
    for (let turn = 0; turn < 10 && tracker.live.size > 0; turn++) {
      const changes = tracker.changes
      yield* nextTurn
      if (tracker.changes === changes && allBlocked(tracker.live)) return true
    }
    return tracker.live.size === 0
  }
)

const monotonicNow = (): number => Number(monotonicNowNanos()) / 1_000_000

/**
 * Calls `onStall` with a {@link snapshot} after at least `quietFor` of real
 * time with live fibers and no observed start, block, unblock or end event.
 *
 * **Details**
 *
 * Reports once per quiet period. Another lifecycle event allows a new
 * report after the next quiet period. Uses host timers independently of
 * Effect's scheduler and clock, and unrefs the timer where supported.
 * The timer stops when the scope closes.
 *
 * Quiet time alone does not prove a deadlock. See **Reading a stall** in
 * the module documentation. The host event loop must be able to run timers
 * for reports to arrive.
 *
 * **Example** (Listing fibers after a quiet period)
 *
 * ```ts
 * import { Effect, FiberDiagnostics } from "effect"
 *
 * declare const work: Effect.Effect<void>
 *
 * const program = Effect.gen(function*() {
 *   const diagnostics = yield* FiberDiagnostics.make()
 *   yield* FiberDiagnostics.watch(diagnostics, {
 *     quietFor: "30 seconds",
 *     onStall: (snapshot) => {
 *       for (const entry of snapshot) {
 *         console.error(`#${entry.fiber.id} ${entry._tag}`)
 *       }
 *     }
 *   })
 *   yield* Effect.withSupervisor(work, diagnostics)
 * }).pipe(Effect.scoped)
 * ```
 *
 * @stability experimental
 * @category waiting
 * @since 4.2.1
 */
export const watch: {
  (options: {
    readonly quietFor: Duration.Input
    readonly onStall: (snapshot: ReadonlyArray<FiberState>) => void
  }): (self: FiberDiagnostics) => Effect.Effect<void, never, Scope.Scope>
  (self: FiberDiagnostics, options: {
    readonly quietFor: Duration.Input
    readonly onStall: (snapshot: ReadonlyArray<FiberState>) => void
  }): Effect.Effect<void, never, Scope.Scope>
} = dual(2, (self: FiberDiagnostics, options: {
  readonly quietFor: Duration.Input
  readonly onStall: (snapshot: ReadonlyArray<FiberState>) => void
}): Effect.Effect<void, never, Scope.Scope> =>
  Effect.asVoid(Effect.acquireRelease(
    Effect.sync(() => {
      const tracker = impl(self)
      const quietFor = Duration.toMillis(options.quietFor)
      let seen = tracker.changes
      let since = monotonicNow()
      let stalled = false
      const handle = setInterval(() => {
        const now = monotonicNow()
        if (tracker.changes !== seen) {
          seen = tracker.changes
          since = now
          stalled = false
        } else if (!stalled && tracker.live.size > 0 && now - since >= quietFor) {
          stalled = true
          options.onStall(snapshotUnsafe(self))
        }
      }, Math.max(10, Math.min(1000, quietFor / 4)))
      ;(handle as { unref?: () => void }).unref?.()
      return handle
    }),
    (handle) => Effect.sync(() => clearInterval(handle))
  )))
