import type * as Response from "effect/ai/Response"
import * as Predicate from "effect/Predicate"

const finishReasonMap: Record<string, Response.FinishReason> = {
  end_turn: "stop",
  max_tokens: "length",
  model_context_window_exceeded: "length",
  pause_turn: "pause",
  refusal: "content-filter",
  stop_sequence: "stop",
  tool_use: "tool-calls"
}

/** @internal */
export const resolveFinishReason = (
  finishReason: string,
  hasStructuredOutputTool: boolean = false
): Response.FinishReason => {
  const reason = Object.hasOwn(finishReasonMap, finishReason) ? finishReasonMap[finishReason] : undefined
  if (Predicate.isUndefined(reason)) {
    return "unknown"
  }
  if (hasStructuredOutputTool && reason === "tool-calls") {
    return "stop"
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
