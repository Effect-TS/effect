import * as Context from "../../Context.ts"
import { constUndefined } from "../../Function.ts"

/**
 * The attempt of the `Activity.retry` the current fiber is inside.
 *
 * `firstActivity` is the first activity the attempt started. Unlike completion
 * order, start order is the same on replay.
 *
 * @internal
 */
export const RetryingExecution = Context.Reference<
  | {
    readonly executionId: string | undefined
    firstActivity: string | undefined
    activityFailed: boolean
  }
  | undefined
>(
  "effect/workflow/Activity/RetryingExecution",
  { defaultValue: constUndefined }
)
