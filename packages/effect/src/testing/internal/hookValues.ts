/**
 * What the hooks that have run returned: `Test` reads a hook's value from it
 * (`Hook.value`), and `TestExecutor` provides it to what runs after a hook,
 * for a suite once its `all` hooks run and for each run of a test once its
 * `each` hooks run. Read from the fiber, never kept on a hook, as the tests of
 * a suite run at once and every run of a test runs its `each` hooks again.
 *
 * @internal
 */
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"

/**
 * A missing side of a one-sided hook has no deadline. Keep it distinct
 * from an explicit Effect.void in a two-sided hook.
 *
 * @internal
 */
export const missingPart = Effect.sync(() => undefined)

/**
 * What the hooks that have run returned, by hook.
 *
 * @internal
 */
export type HookValues = ReadonlyMap<object, unknown>

/**
 * No hook has run.
 *
 * @internal
 */
export const empty: HookValues = new Map()

/**
 * What the hooks that have run for the current fiber returned: none outside
 * a suite with hooks.
 *
 * @internal
 */
export const CurrentHookValues: Context.Reference<HookValues> = Context.Reference<HookValues>(
  "effect/testing/internal/hookValues/CurrentHookValues",
  { defaultValue: () => empty }
)
