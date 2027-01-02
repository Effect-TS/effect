import * as Cause from "../Cause.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import type * as Scope from "../Scope.ts"

const interval = 250
const maxMissed = 4

interface Entry<A, E> {
  tick: number
  exit: Exit.Exit<A, E> | undefined
  // The run that replaced this one after its owner stopped ticking
  next: Entry<A, E> | undefined
  readonly waiters: Set<() => void>
}

/**
 * Shares one run of some work between concurrent callers, which may belong to
 * different Cloudflare Workers requests.
 *
 * Workers cannot resume a request from another request's I/O, and drops the
 * work of a request that has ended. So callers do not wait on the fiber:
 *
 * - Each waits on a native promise of its own, which Workers resumes in the
 *   request that created it. Its timer counts as pending work, without which
 *   Workers cancels the request as hung.
 * - The request running the work ticks while it is alive. When the ticks stop,
 *   a waiter runs the work again.
 *
 * @internal
 */
export const make = <A, E>(options: {
  readonly scope: Scope.Scope
  /** Given to waiters when the work is interrupted, as it is when the scope closes. */
  readonly closed: Exit.Exit<A, E>
  /** Called before waiters resume, but not for a run that was replaced. */
  readonly onExit: (exit: Exit.Exit<A, E>) => void
}) => {
  let current: Entry<A, E> | undefined

  // Must run uninterruptibly, so an entry always has a fiber that settles it
  const start = (work: Effect.Effect<A, E>): Effect.Effect<Entry<A, E>> =>
    Effect.suspend(() => {
      const entry: Entry<A, E> = { tick: 0, exit: undefined, next: undefined, waiters: new Set() }
      const timer = setInterval(() => entry.tick++, interval)
      ;(timer as any).unref?.()
      if (current !== undefined) current.next = entry
      current = entry
      return Effect.map(Effect.forkIn(work, options.scope, { uninterruptible: false }), (fiber) => {
        // Unlike `Effect.onExit`, an observer also sees a fiber that a closed
        // scope interrupts before it starts
        fiber.addObserver((exit) => {
          clearInterval(timer)
          entry.exit = Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) ? options.closed : exit
          if (current === entry) {
            current = undefined
            options.onExit(entry.exit)
          }
          entry.waiters.forEach((resume) => resume())
        })
        return entry
      })
    })

  // Resolves when the entry has an exit, or its owner stops ticking
  const settled = (entry: Entry<A, E>) =>
    Effect.promise((signal) => {
      let timer: ReturnType<typeof setInterval>
      let resume!: () => void
      return new Promise<void>((resolve) => {
        resume = resolve
        let seen = entry.tick
        let missed = 0
        timer = setInterval(() => {
          missed = entry.tick === seen ? missed + 1 : 0
          seen = entry.tick
          if (missed >= maxMissed) resolve()
        }, interval)
        ;(timer as any).unref?.()
        entry.waiters.add(resolve)
        signal.addEventListener("abort", resume)
        if (entry.exit !== undefined) resolve()
      }).then(() => {
        // Runs in the waiter's request, which owns the timer
        clearInterval(timer)
        entry.waiters.delete(resume)
      })
    })

  const run = (work: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.uninterruptibleMask((restore) => {
      const wait = (entry: Entry<A, E>): Effect.Effect<A, E> =>
        Effect.flatMap(restore(settled(entry)), () => {
          if (entry.exit !== undefined) return entry.exit
          return entry.next !== undefined ? wait(entry.next) : Effect.flatMap(start(work), wait)
        })
      return Effect.suspend(() => current !== undefined ? wait(current) : Effect.flatMap(start(work), wait))
    })

  return { run, isPending: () => current !== undefined }
}
