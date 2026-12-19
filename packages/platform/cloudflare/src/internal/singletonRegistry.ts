/** @internal */
import type * as Context from "effect/Context"
import type * as Effect from "effect/Effect"

/** @internal */
export interface SingletonRegistration {
  readonly run: Effect.Effect<void, unknown, never>
  readonly context: Context.Context<never>
}
