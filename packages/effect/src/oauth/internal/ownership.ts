import * as Cause from "../../Cause.ts"
import * as Effect from "../../Effect.ts"
import * as Exit from "../../Exit.ts"
import * as Fiber from "../../Fiber.ts"
import * as OAuthError from "../OAuthError.ts"

/**
 * Each operation belongs to the factory's Scope and is joined by its caller.
 *
 * @internal
 */
export const make = Effect.fnUntraced(function*(endpoint: OAuthError.TransportFailed["endpoint"]) {
  const scope = yield* Effect.scope

  const closed = () =>
    new OAuthError.OAuthError({
      reason: new OAuthError.TransportFailed({
        endpoint,
        description: "The owning scope is closed"
      })
    })

  const available = Effect.suspend(() => scope.state._tag === "Closed" ? Effect.fail(closed()) : Effect.void)

  // Closure cannot publish success or a definite rejection. Keep failures from
  // joined work observable even when closure or caller interruption wins.
  const use = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      let delivered = false

      return Effect.acquireUseRelease(
        available.pipe(Effect.andThen(Effect.forkIn(effect, scope, { uninterruptible: false }))),
        (fiber) =>
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function*() {
              const exit = yield* restore(Fiber.await(fiber))

              delivered = true
              if (scope.state._tag === "Closed") {
                if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
                  return yield* Effect.failCause(Cause.map(exit.cause, closed))
                }

                return yield* closed()
              }

              return yield* exit
            })
          ),
        (fiber) =>
          Effect.gen(function*() {
            yield* Fiber.interrupt(fiber)
            const exit = yield* Fiber.await(fiber)

            if (!delivered && Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
              return yield* Effect.failCause(exit.cause)
            }
          })
      )
    })

  return { available, use }
})
