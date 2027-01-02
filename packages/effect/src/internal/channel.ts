import * as Effect from "../Effect.ts"
import * as Exit from "../Exit.ts"
import * as Latch from "../Latch.ts"
import * as Scope from "../Scope.ts"

/** @internal */
export interface SourceScope {
  readonly scope: Scope.Closeable
  readonly close: (exit: Exit.Exit<unknown, unknown>) => Effect.Effect<void>
}

/**
 * Forks a scope for the source of an operator, which the operator can close
 * before `parent` closes.
 *
 * Nothing observes the result of closing it early, so `close` never fails.
 * Instead, `parent` waits for it and reports the failures of its finalizers, as
 * if the source had used `parent` directly.
 *
 * @internal
 */
export const forkSourceScope = (parent: Scope.Scope): Effect.Effect<SourceScope> =>
  Effect.suspend(() => {
    const scope = Scope.makeUnsafe()
    const closed = Latch.makeUnsafe()
    let closing = false
    let result: Exit.Exit<void> = Exit.void
    const close = (exit: Exit.Exit<unknown, unknown>): Effect.Effect<void> =>
      Effect.uninterruptible(Effect.suspend(() => {
        if (closing) return Effect.flatMap(closed.await, () => result)
        closing = true
        return Effect.onExitPrimitive(Scope.close(scope, exit), (exit) => {
          result = exit
          closed.openUnsafe()
          return undefined
        })
      }))
    return Effect.as(Scope.addFinalizerExit(parent, close), {
      scope,
      close: (exit) => Effect.ignoreCause(close(exit))
    })
  })
