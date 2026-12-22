import * as Context from "../../Context.ts"

/**
 * Set while an exporter logs a partial success, so that `OtlpLogger` skips the
 * record instead of exporting it.
 */
export const IsPartialSuccessLog = Context.Reference<boolean>(
  "effect/observability/internal/IsPartialSuccessLog",
  { defaultValue: () => false }
)
