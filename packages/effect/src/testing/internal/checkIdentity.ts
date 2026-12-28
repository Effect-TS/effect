import * as Cause from "../../Cause.ts"
import * as Exit from "../../Exit.ts"
import type { CheckError, Options } from "../TestProperty.ts"
import { isModelFailure } from "./checkOutcome.ts"
import { type Check, evidenceVersion } from "./checkReplay.ts"
import { ConcurrentFailure } from "./concurrentFailure.ts"
import { idFromKey } from "./ids.ts"
import { errorFields, inspect, isRedactable } from "./inspection.ts"
import { frameOf } from "./location.ts"

// Keep the manifest hash compatible with existing saved inputs.
export const inputHash = (value: unknown) => idFromKey(JSON.stringify(inspect(value, undefined, true)))

// Shrinking may move an operation or change its result. Exact replay must
// match the final occurrence and observation. Never sign a partial preview.
export const identify = (
  kind: Check["kind"],
  options: Options | undefined,
  result: Extract<CheckError["result"], { _tag: "Falsified" }>,
  cause: unknown
): Check | undefined => {
  if (result.failure._tag === "PropertyError" && result.failure.error.reasons.length !== 1) return
  let complete = true
  const observe = (value: unknown) =>
    inspect(
      value,
      () => {
        complete = false
      },
      true,
      true
    )
  const failure = (error: unknown): unknown => {
    if (error instanceof ConcurrentFailure) {
      return [observe(error.report.verdict), error.report.history.map(observe), error.report.schedule]
    }
    if (!(error instanceof Error)) return observe(error)
    const fields = isRedactable(error) ? undefined : errorFields(error)
    if (!fields) {
      complete = false
      return
    }
    const site = typeof fields.operator === "string"
      ? fields.stack?.split("\n").map(frameOf).find((frame) => frame !== undefined)
      : undefined
    return observe([
      error,
      fields.operator,
      site?.file.split(/[\\/]/).pop(),
      site?.line,
      site?.column
    ])
  }
  try {
    let phase: Check["phase"]
    let error = cause
    let occurrence: unknown
    if (kind === "model") {
      if (!isModelFailure(cause)) return
      phase = cause.reason
      error = cause.cause === undefined ? undefined : Cause.squash(cause.cause)
      const step = cause.steps.at(-1)
      occurrence = step &&
        [
          cause.steps.length,
          step.command,
          step.exit._tag,
          Exit.isSuccess(step.exit) ? observe(step.exit.value) : failure(Cause.squash(step.exit.cause))
        ]
    }
    const evidence = [
      observe(result.initialInput),
      observe(result.shrunkInput),
      phase,
      occurrence,
      result.failure._tag === "PropertyError" ? result.failure.error.reasons[0]._tag : result.failure._tag,
      failure(error)
    ]
    if (!complete) return
    return {
      kind,
      name: options?.name,
      revision: options?.revision,
      phase,
      evidence: evidenceVersion,
      inputHash: inputHash(result.shrunkInput),
      fingerprint: idFromKey(JSON.stringify(evidence))
    }
  } catch {
    // A proxy or a custom error cannot replace the original failure.
    return
  }
}
