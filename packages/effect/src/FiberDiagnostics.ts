/**
 * Keeps track of what the fibers of a program are doing: which are alive,
 * who forked them, and what each blocked one waits on. It also counts every
 * change, so you can tell whether anything happened, and keeps the causes of
 * fibers that died while nobody waited on them.
 *
 * A `FiberDiagnostics` is a {@link Supervisor.Supervisor}: install it like
 * any Supervisor, then read it at any time. Use it to:
 *
 * - list every fiber when a program hangs, on a signal or from a debug
 *   endpoint ({@link snapshot});
 * - get called back when nothing has happened for a while ({@link watch});
 * - find the fibers a region left running ({@link settle}, {@link snapshot});
 * - find defects of fibers nobody joined ({@link unjoinedDefects}).
 *
 * It holds the fibers and the objects they wait on, not a description of
 * them: presenting them is up to you. A fiber's `id` is the one loggers show,
 * and its `context` holds its `Effect.fn` frames
 * (`References.CurrentStackFrame`), span and log annotations. An object a
 * fiber waits on can describe itself with `toJSON` (see `Inspectable`).
 *
 * **Where it looks**
 *
 * It sees the fibers created where it is installed, as described in the
 * `Supervisor` module: `Effect.withSupervisor` around `main` sees the main
 * fiber and everything it forks.
 *
 * **Reading a stall**
 *
 * {@link watch} proves one fact: no observed fiber started, blocked, unblocked
 * or ended for at least `quietFor` of real time. It cannot prove that the
 * program is stuck. Grade the stall from the snapshot it passes to `onStall`:
 *
 * | Snapshot once quiet | Meaning | Why it can't say more |
 * |:--|:--|:--|
 * | Any fiber `Running` | Busy | A long computation and a loop that only yields look the same. |
 * | None `Running`, some `Pending` | Waiting on I/O, a timer or a promise | Slow and stuck look the same; it may still finish. |
 * | All `Blocked` | No observed fiber is running or pending | Every observed fiber is waiting on a known `blockedOn` primitive; a callback outside the fibers (for example `Stream.callback`, `Stream.fromEventListener`, or a `setTimeout` completing a `Deferred`) or an already-scheduled wake-up (such as from a `Queue` or `Semaphore`) may still unblock one. If none is outstanding, the fibers are deadlocked. Under `TestClock`, check `blockedOn` for a `TestClock` sleep latch. |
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
 * - The region's own fiber is always listed because its joiner sits outside
 *   the region; pass `{ except: exit.cause }` to {@link unjoinedDefects} to
 *   exclude it along with anything that reached the result.
 * - Unjoined defect entries keep only `fiberId` and `cause` (never the fiber),
 *   are retained until the `FiberDiagnostics` is dropped (reads do not clear
 *   them), and are capped at the most recent 100.
 *
 * @stability experimental
 * @since 4.2.1
 */
import * as Cause from "./Cause.ts"
import * as Duration from "./Duration.ts"
import * as Effect from "./Effect.ts"
import type * as Exit from "./Exit.ts"
import type * as Fiber from "./Fiber.ts"
import { dual } from "./Function.ts"
import type * as Inspectable from "./Inspectable.ts"
import { PipeInspectableProto } from "./internal/core.ts"
import type { Pipeable } from "./Pipeable.ts"
import * as Predicate from "./Predicate.ts"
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
 * on. A callback outside the fibers can still complete primitives like a
 * Queue or Deferred.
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
 * - `changes`: lifecycle events so far (start, block, unblock, end). If it
 *   is the same as before, nothing happened in between.
 * - `running`: live {@link Running} fibers.
 * - `blocked`: live {@link Blocked} fibers. When it is the only nonzero
 *   count, every observed fiber is waiting on a known primitive — no fiber is
 *   currently running, though an already-scheduled wake-up (for example from a
 *   Queue or Semaphore) or an external callback may still unblock one.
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
  readonly fiber: AnyFiber
  readonly parent: AnyFiber | undefined
  tag: "Running" | "Blocked" | "Pending"
  blockedOn: object | undefined
}

interface FiberDiagnosticsImpl extends FiberDiagnostics {
  // in start order
  readonly live: Map<AnyFiber, LiveRecord>
  readonly defects: Array<UnjoinedDefect>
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
  toJSON(this: FiberDiagnostics) {
    return { _id: "FiberDiagnostics", ...statsUnsafe(this) }
  },
  onStart(this: FiberDiagnosticsImpl, fiber: AnyFiber, parent: AnyFiber | undefined) {
    // a fiber forks while it runs: a forker it sees is live
    const seen = parent !== undefined && this.live.has(parent)
    this.live.set(fiber, { fiber, parent: seen ? parent : undefined, tag: "Running", blockedOn: undefined })
    this.started++
    this.changes++
  },
  onEnd(this: FiberDiagnosticsImpl, fiber: AnyFiber, exit: Exit.Exit<unknown, unknown>) {
    if (!this.live.delete(fiber)) return
    this.changes++
    if (exit._tag === "Success" || !Cause.hasDies(exit.cause) || isAwaited(this.live, fiber)) return
    if (this.defects.length === maxDefects) this.defects.shift()
    this.defects.push({ fiberId: fiber.id, cause: exit.cause })
  },
  onBlock(this: FiberDiagnosticsImpl, fiber: AnyFiber, blockedOn: object | undefined) {
    const record = this.live.get(fiber)
    if (record === undefined) return
    if (blockedOn === undefined) {
      record.tag = "Pending"
      record.blockedOn = undefined
    } else {
      record.tag = "Blocked"
      record.blockedOn = blockedOn
    }
    this.changes++
  },
  onUnblock(this: FiberDiagnosticsImpl, fiber: AnyFiber) {
    const record = this.live.get(fiber)
    if (record === undefined || record.tag === "Running") return
    record.tag = "Running"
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
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const makeUnsafe = (): FiberDiagnostics => {
  const self = Object.create(Proto)
  self.live = new Map()
  self.defects = []
  self.started = 0
  self.changes = 0
  return self
}

/**
 * Creates a {@link FiberDiagnostics}, to install like any Supervisor.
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
export const make = (): Effect.Effect<FiberDiagnostics> => Effect.sync(makeUnsafe)

// -------------------------------------------------------------------------------------
// getters
// -------------------------------------------------------------------------------------

const impl = (self: FiberDiagnostics): FiberDiagnosticsImpl => self as FiberDiagnosticsImpl

/**
 * The live fibers it sees and what each one is doing, in the order they
 * started, now.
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
  for (const record of impl(self).live.values()) {
    switch (record.tag) {
      case "Running":
        states.push({ _tag: "Running", fiber: record.fiber, parent: record.parent })
        break
      case "Blocked":
        states.push({ _tag: "Blocked", fiber: record.fiber, parent: record.parent, blockedOn: record.blockedOn! })
        break
      case "Pending":
        states.push({ _tag: "Pending", fiber: record.fiber, parent: record.parent })
        break
    }
  }
  return states
}

/**
 * The live fibers it sees and what each one is doing, in the order they
 * started. See {@link FiberState}.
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
 * The counts of the fibers it sees, now.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.1
 */
export const statsUnsafe = (self: FiberDiagnostics): Stats => {
  const { changes, live, started } = impl(self)
  let running = 0
  let blocked = 0
  let pending = 0
  for (const record of live.values()) {
    switch (record.tag) {
      case "Running":
        running++
        break
      case "Blocked":
        blocked++
        break
      case "Pending":
        pending++
        break
    }
  }
  return { started, changes, running, blocked, pending }
}

/**
 * The counts of the fibers it sees. See {@link Stats}.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.1
 */
export const stats = (self: FiberDiagnostics): Effect.Effect<Stats> => Effect.sync(() => statsUnsafe(self))

/**
 * The causes of fibers that died with at least one defect while no fiber it
 * sees was waiting on them, now: the last 100.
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
  if (options?.except === undefined) return defects.slice()
  const held = new Set<unknown>()
  for (const reason of options.except.reasons) if (Cause.isDieReason(reason)) held.add(reason.defect)
  if (held.size === 0) return defects.slice()
  return defects.filter((entry) => {
    for (const reason of entry.cause.reasons) {
      if (Cause.isDieReason(reason) && !held.has(reason.defect)) return true
    }
    return false
  })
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

// a macrotask: `setImmediate` where there is one, as `setTimeout` waits at least 1 ms on Node
const nextTurn = Effect.callback<void>((resume) => {
  if (typeof setImmediate === "function") {
    const handle = setImmediate(() => resume(Effect.void))
    return Effect.sync(() => clearImmediate(handle))
  }
  const handle = setTimeout(() => resume(Effect.void), 0)
  return Effect.sync(() => clearTimeout(handle))
})

/**
 * Waits for fibers that are still finishing, so they aren't taken for
 * fibers left running.
 *
 * **Details**
 *
 * It waits a macrotask at a time while a fiber it sees is {@link Running} or
 * {@link Pending}, or something changed during the last one, at most 10
 * times. For example, an interrupted request's fiber may still wait for its
 * socket to close.
 *
 * @stability experimental
 * @category waiting
 * @since 4.2.1
 */
export const settle: (self: FiberDiagnostics) => Effect.Effect<void> = Effect.fnUntraced(
  function*(self: FiberDiagnostics) {
    const tracker = impl(self)
    for (let turn = 0; turn < 10 && tracker.live.size > 0; turn++) {
      const changes = tracker.changes
      yield* nextTurn
      const { pending, running } = statsUnsafe(self)
      if (tracker.changes === changes && running === 0 && pending === 0) return
    }
  }
)

const monotonicNow = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now()

/**
 * Calls `onStall` with a {@link snapshot} once nothing has happened for
 * `quietFor` while fibers are alive: no fiber started, blocked, resumed or
 * ended.
 *
 * **Details**
 *
 * It calls `onStall` again only after something happened and then stopped
 * again. It checks on the runtime's own timers, outside Effect, so it works
 * when the program's scheduler or clock is what is stuck, and it doesn't keep
 * the process alive. It stops when the scope closes.
 *
 * Quiet time alone does not prove a deadlock — grade the snapshot passed to
 * `onStall` (see **Reading a stall** in the module documentation).
 *
 * **Example** (Listing the fibers once a program stops making progress)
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
