import * as Context from "../../Context.ts"
import { constUndefined } from "../../Function.ts"

/**
 * The `Activity.retry` the current fiber is inside, and the last activity whose
 * stored result is a failure.
 *
 * @internal
 */
export const RetryingExecution = Context.Reference<
  { readonly executionId: string | undefined; failedActivity: string | undefined } | undefined
>(
  "effect/workflow/Activity/RetryingExecution",
  { defaultValue: constUndefined }
)
