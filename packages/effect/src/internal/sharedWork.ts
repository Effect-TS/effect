import * as Cause from "../Cause.ts"
import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import type * as Scope from "../Scope.ts"
import * as effect from "./effect.ts"

const interval = 250
const maxMissed = 4

interface Entry<A, E> {
  tick: number
  exit: Exit.Exit<A, E> | undefined
  // The run that replaced this one after its owner stopped ticking
  next: Entry<A, E> | undefined
  readonly fiber: Fiber.Fiber<A, E>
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

  // Synchronous, so no yield or interruption can come between a caller's
  // decision to start, the claim, and the fork that settles it
  const start = (work: Effect.Effect<A, E>): Entry<A, E> => {
    const fiber = effect.forkUnsafe(effect.getCurrentFiber()!, work, false, true)
    const entry: Entry<A, E> = { tick: 0, exit: undefined, next: undefined, fiber, waiters: new Set() }
    let restored = false
    const timer = setInterval(() => {
      entry.tick++
      // Replaced, but alive after all, so the scope must interrupt it again
      if (entry.next !== undefined && !restored) {
        restored = true
        Fiber.runIn(fiber, options.scope)
      }
    }, interval)
    ;(timer as any).unref?.()
    if (current !== undefined) {
      current.next = entry
      // The fiber of an ended request never exits, so it cannot do this itself
      effect.scopeRemoveFinalizerUnsafe(options.scope, current.fiber)
    }
    current = entry
    fiber.addObserver((exit) => {
      clearInterval(timer)
      entry.exit = Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) ? options.closed : exit
      if (current === entry) {
        current = undefined
        options.onExit(entry.exit)
      }
      entry.waiters.forEach((resume) => resume())
    })
    // Interrupts the fiber before it starts if the scope is closed
    Fiber.runIn(fiber, options.scope)
    return entry
  }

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

  /**
   * `skip` can answer without the work. It is called in the same step as the
   * claim, so what it decides on cannot change before the work starts.
   */
  const run = <B = never>(
    work: Effect.Effect<A, E>,
    skip?: () => Effect.Effect<B, E> | undefined
  ): Effect.Effect<A | B, E> => {
    const wait = (entry: Entry<A, E>): Effect.Effect<A, E> =>
      Effect.flatMap(settled(entry), () => entry.exit ?? wait(entry.next ?? start(work)))
    return Effect.suspend((): Effect.Effect<A | B, E> => skip?.() ?? wait(current ?? start(work)))
  }

  return { run, isPending: () => current !== undefined }
}
