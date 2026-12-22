/**
 * The attribute for the tag of an error's `reason`, as matched by
 * `Effect.catchReason`. Only the tag is exported, never the reason's fields.
 */
export const reasonAttribute = "effect.error.reason"

// Reading the tag can run user code, which must not affect the traced program.
export const reasonTag = (error: Error): string | undefined => {
  try {
    const tag = (error as { readonly reason?: { readonly _tag?: unknown } }).reason?._tag
    return typeof tag === "string" ? tag : undefined
  } catch {
    return undefined
  }
}
