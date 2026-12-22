import { hasProperty } from "../../Predicate.ts"

/**
 * The attribute for the tag of an error's `reason`, as matched by
 * `Effect.catchReason`. Only the tag is exported, never the reason's fields.
 */
export const reasonAttribute = "effect.error.reason"

export const reasonTag = (error: Error): string | undefined =>
  hasProperty(error, "reason") && hasProperty(error.reason, "_tag") && typeof error.reason._tag === "string"
    ? error.reason._tag
    : undefined
