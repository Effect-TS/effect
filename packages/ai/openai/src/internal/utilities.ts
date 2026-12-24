import type * as Response from "effect/ai/Response"

const finishReasonMap: Record<string, Response.FinishReason> = {
  content_filter: "content-filter",
  function_call: "tool-calls",
  length: "length",
  max_output_tokens: "length",
  stop: "stop",
  tool_calls: "tool-calls"
}

/** @internal */
export const escapeJSONDelta = (delta: string): string => JSON.stringify(delta).slice(1, -1)

/** @internal */
export const resolveFinishReason = (
  finishReason: string | null | undefined,
  hasToolCalls: boolean,
  hasRefusal: boolean
): Response.FinishReason => {
  if (finishReason == null) {
    return hasToolCalls ? "tool-calls" : hasRefusal ? "content-filter" : "stop"
  }
  const reason = Object.hasOwn(finishReasonMap, finishReason) ? finishReasonMap[finishReason] : undefined
  if (reason == null) {
    return hasToolCalls ? "tool-calls" : "unknown"
  }
  return reason
}

/**
 * Tool call input must be a JSON object. Wraps the raw text of malformed
 * arguments, returned by deferred tool call validation, to send it back.
 *
 * @internal
 */
export const toToolCallInput = (params: unknown): unknown =>
  typeof params === "string" ? { INVALID_JSON: params } : params
