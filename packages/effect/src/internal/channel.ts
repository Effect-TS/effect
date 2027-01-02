import * as Deferred from "../Deferred.ts"
import * as Effect from "../Effect.ts"
import type * as Exit from "../Exit.ts"
import * as Fiber from "../Fiber.ts"
import * as Scope from "../Scope.ts"
import { fiberChildren, fiberIsWithin, forkUnsafe } from "./effect.ts"

/** @internal */
export interface Source {
  readonly scope: Scope.Scope
  /** Runs the effect that starts the source. */
  readonly start: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  /**
   * Forks the effect that pulls the source into `scope`. Whatever uses the source
   * must run in its fiber or a child of it.
   */
  readonly fork: <A, E, R>(effect: Effect.Effect<A, E, R>, scope: Scope.Scope) => Effect.Effect<void, never, R>
  /** Interrupts the fiber that pulls the source, and closes the source once it has exited. */
  readonly stopUnsafe: (exit: Exit.Exit<unknown, unknown>) => void
}

/**
 * Makes the source of an operator that pulls it in a background fiber, and can
 * stop it before `parent` closes.
 *
 * A fiber only exits once its children have, so nothing uses the resources of the
 * source anymore when they are released.
 *
 * Nothing observes the result of stopping the source early. Instead, `parent`
 * waits for it and reports the failures of its finalizers, as if the source had
 * used `parent` directly.
 *
 * @internal
 */
export const makeSource = (parent: Scope.Scope): Effect.Effect<Source> =>
  Effect.withFiber((fiber) => {
    const scope = Scope.makeUnsafe()
    const runFork = Effect.runForkWith(fiber.context)
    // The fibers that have to exit before the source is closed. They and their
    // children can close `parent`, and must not wait for themselves then.
    const users = new Set<Fiber.Fiber<unknown, unknown>>()
    let startChildren: ReadonlyArray<Fiber.Fiber<unknown, unknown>> = []
    let puller: Fiber.Fiber<unknown, unknown> | undefined
    let stopped = false
    const closed = Deferred.makeUnsafe<void>()
    const interruptPuller = Effect.withFiber((fiber) => {
      if (puller === undefined || puller === fiber) return Effect.void
      if (!fiberIsWithin(fiber, users)) return Fiber.interrupt(puller)
      puller.interruptUnsafe(fiber.id)
      return Effect.void
    })
    const source: Source = {
      scope,
      // This runs in the fiber of the consumer, so children forked by it can
      // outlive the source.
      start: (effect) =>
        Effect.withFiber((fiber) => {
          const before = new Set(fiberChildren(fiber))
          return Effect.tap(effect, () => {
            startChildren = Array.from(fiberChildren(fiber) ?? []).filter((child) => !before.has(child))
            for (const child of startChildren) users.add(child)
            return Effect.void
          })
        }),
      fork: (effect, forkScope) =>
        Effect.withFiber((fiber) => {
          if (stopped) return Effect.void
          puller = forkUnsafe(fiber, effect, false, true)
          users.add(puller)
          return Scope.addFinalizer(forkScope, interruptPuller)
        }),
      stopUnsafe: (exit) => {
        if (stopped) return
        stopped = true
        const close = Effect.withFiber((fiber) => {
          users.add(fiber)
          return Effect.andThen(Fiber.interruptAll(startChildren), Scope.close(scope, exit))
        })
        const runClose = () => {
          runFork(Deferred.into(close, closed))
        }
        if (puller === undefined) return runClose()
        puller.interruptUnsafe()
        puller.addObserver(runClose)
      }
    }
    return Effect.as(
      Scope.addFinalizerExit(parent, (exit) =>
        Effect.withFiber((fiber) => {
          if (stopped && !fiberIsWithin(fiber, users)) return Deferred.await(closed)
          stopped = true
          return Effect.andThen(interruptPuller, Scope.close(scope, exit))
        })),
      source
    )
  })
