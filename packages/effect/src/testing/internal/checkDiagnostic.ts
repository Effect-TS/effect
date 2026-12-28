import * as Cause from "../../Cause.ts"
import * as Exit from "../../Exit.ts"
import type { ShrinkObserver } from "../../internal/arbitrary/runner.ts"
import * as Schema from "../../Schema.ts"
import type * as TestProperty from "../TestProperty.ts"
import * as Outcome from "./checkOutcome.ts"
import { Schedule } from "./checkRecipe.ts"
import { ConcurrentFailure } from "./concurrentFailure.ts"
import { errorFields, inspect, isRedactable } from "./inspection.ts"

const Candidate = Schema.Struct({
  outcome: Schema.Literals(["Discarded", "Skipped", "Passed", "DifferentFailure", "Accepted"]),
  input: Schema.optional(Schema.Json)
})

const Model = Schema.Struct({
  phase: Schema.Literals(["Invariant", "Postcondition"]),
  // Zero is the invariant before the first command. Other steps are one-based.
  step: Schema.Number,
  command: Schema.optional(Schema.String),
  reference: Schema.optional(Schema.Number),
  args: Schema.optional(Schema.Json),
  before: Schema.optional(Schema.Json),
  after: Schema.Json,
  exit: Schema.optional(Schema.Struct({
    _tag: Schema.Literals(["Success", "Failure"]),
    value: Schema.Json
  }))
})

export const Diagnostic = Schema.Struct({
  kind: Schema.Literals(["property", "model"]),
  concurrent: Schema.optional(Schema.Struct({
    verdict: Schema.Json,
    history: Schema.Array(Schema.Json).check(Schema.isMaxLength(24)),
    schedule: Schedule
  })),
  outcome: Schema.Literals([
    "Falsified",
    "Exhausted",
    "ReplayMismatch",
    "FeedbackFailed",
    "SetupFailed",
    "CleanupFailed",
    "Inconclusive",
    "AssertionFailed",
    "OperationFailed"
  ]),
  reason: Schema.optional(Schema.String),
  runs: Schema.Number,
  discards: Schema.Number,
  attempts: Schema.Number,
  reductions: Schema.Number,
  initial: Schema.optional(Schema.Json),
  reduced: Schema.optional(Schema.Json),
  failure: Schema.optional(Schema.Json),
  model: Schema.optional(Model),
  feedback: Schema.optional(Schema.Array(Schema.Json).check(Schema.isMaxLength(4))),
  cleanup: Schema.optional(Schema.Array(Schema.Json).check(Schema.isMaxLength(4))),
  trace: Schema.optional(Schema.Array(Candidate).check(Schema.isMaxLength(24))),
  truncated: Schema.Boolean
})
export type Diagnostic = typeof Diagnostic.Type

// Bound the encoded bytes too. JSON escaping and multi-byte strings can cost
// more than the item and depth limits of the ordinary assertion inspector.
const encoder = new TextEncoder()
export const bounded = (input: unknown, limit = 4096, clipped?: () => void): Schema.Json => {
  const value = inspect(input, clipped, true)
  const json = JSON.stringify(value)
  if (json.length <= limit && encoder.encode(json).length <= limit) return value
  clipped?.()
  // A bounded preview is still useful for a large sequence. Count escaped
  // bytes of the preview, including the JSON quotes around it.
  let end = Math.min(json.length, limit - 4)
  while (end > 0) {
    const preview = json.slice(0, end) + "…"
    if (encoder.encode(JSON.stringify(preview)).length <= limit) return preview
    end = Math.floor(end * 0.75)
  }
  return "…"
}

export const wireError = (error: unknown): Schema.Json => {
  const value = errorValue(error)
  if (!(error instanceof Error) || typeof value !== "object" || value === null || !("message" in value)) return value
  const stack = errorFields(error, true)?.stack
  if (stack !== undefined) {
    const withStack = { ...value, stack: stack.slice(0, 4096) }
    if (encoder.encode(JSON.stringify(withStack)).length <= 4096) return withStack
  }
  return value
}

// The legacy cause is serialized alongside the diagnostic. Never let that
// second copy expose the entire command trace, fixture, getters or toJSON.
const errorValue = (error: unknown, limit = 4096, clipped?: () => void): Schema.Json => {
  try {
    if (isRedactable(error)) return "<redacted>"
    if (error instanceof Error) {
      const fields = errorFields(error)
      if (!fields) {
        clipped?.()
        return "[unreadable Error]"
      }
      return bounded({ name: fields.name, message: fields.message }, limit, clipped)
    }
    if (Outcome.isModelFailure(error)) return { _tag: error._tag, reason: error.reason }
    return bounded(error, limit, clipped)
  } catch {
    clipped?.()
    return "[inspection threw]"
  }
}

export interface Observer extends ShrinkObserver {
  feedback?: Array<unknown>
  readonly trace?: Array<typeof Candidate.Type>
  truncated: boolean
}

export const observer = (enabled: boolean): Observer => {
  if (!enabled) return { attempts: 0, replayed: 0, truncated: false }
  const trace: Array<typeof Candidate.Type> = []
  return {
    attempts: 0,
    replayed: 0,
    truncated: false,
    trace,
    record(outcome, input) {
      if (trace.length >= 24) {
        this.truncated = true
        return
      }
      trace.push(
        input === undefined ? { outcome } : {
          outcome,
          input: bounded(input, 384, () => {
            this.truncated = true
          })
        }
      )
    }
  }
}

export const history = (failure: ConcurrentFailure, clipped?: () => void): Diagnostic["concurrent"] => ({
  verdict: bounded(failure.report.verdict, 1024, clipped),
  history: failure.report.history.map((operation) => bounded(operation, 512, clipped)),
  schedule: failure.report.schedule
})

export const describe = (
  kind: Diagnostic["kind"],
  result: Exclude<TestProperty.CheckError["result"], { _tag: "EvaluationFailed" }>,
  observed: Observer,
  scheduled = false
): Diagnostic => {
  const clipped = () => {
    observed.truncated = true
  }
  const value = (u: unknown) => bounded(u, 1024, clipped)
  const error = (u: unknown) => errorValue(u, 1024, clipped)
  const counts = {
    kind,
    ...(observed.feedback ? { feedback: observed.feedback.map(error) } : {}),
    runs: result._tag === "RegressionFailed"
      ? 1
      : result._tag === "ReplayMismatch"
      ? Number(observed.replayRoot === "Generated")
      : result.runs,
    discards: result._tag === "RegressionFailed"
      ? 0
      : result._tag === "ReplayMismatch"
      ? Number(observed.replayRoot === "Discarded")
      : result.discards,
    attempts: observed.attempts,
    reductions: result._tag === "Falsified" ? result.shrinks : observed.replayed,
    ...(observed.trace === undefined ? {} : { trace: observed.trace })
  }
  if (result._tag !== "Falsified" && result._tag !== "RegressionFailed") {
    return {
      ...counts,
      outcome: result._tag,
      ...(result._tag === "ReplayMismatch" || result._tag === "Inconclusive" ? { reason: result.reason } : {}),
      truncated: observed.truncated
    }
  }
  let outcome: Diagnostic["outcome"] = "Falsified"
  let model: Diagnostic["model"]
  let concurrent: Diagnostic["concurrent"]
  let reason: string | undefined
  let failure: Schema.Json | undefined
  let cleanup: Array<Schema.Json> | undefined
  if (result.failure._tag === "PropertyError") {
    const cause = result.failure.error
    const primary = Cause.squash(cause)
    outcome = Outcome.classify(kind, cause, scheduled)
    if (primary instanceof ConcurrentFailure && outcome === "Falsified") {
      concurrent = history(primary, clipped)
      failure = primary.message
    } else if (kind === "model" && outcome === "Falsified" && Outcome.isModelFailure(primary)) {
      const step = primary.steps.at(-1)
      const command = step?.command
      if (command !== undefined && command.length > 128) clipped()
      model = {
        phase: primary.reason,
        step: primary.steps.length,
        after: value(primary.model),
        ...(step === undefined ? {} : {
          command: command?.slice(0, 128),
          reference: step.reference.id,
          ...(step.args === undefined ? {} : { args: value(step.args) }),
          before: value(step.model),
          exit: Exit.isSuccess(step.exit)
            ? { _tag: "Success", value: value(step.exit.value) }
            : { _tag: "Failure", value: error(Cause.squash(step.exit.cause)) }
        })
      }
      if (primary.cause !== undefined) failure = error(Cause.squash(primary.cause))
    } else {
      failure = error(primary)
      if (scheduled) reason = "Concurrent"
    }
    if (cause.reasons.length > 1) {
      cleanup = []
      for (const reason of cause.reasons.slice(1)) {
        if (reason._tag === "Interrupt") continue
        const extra = reason._tag === "Fail" ? reason.error : reason.defect
        if (cleanup.length === 4) {
          clipped()
          break
        }
        cleanup.push(error(extra))
      }
    }
  }
  return {
    ...counts,
    outcome,
    ...(result._tag === "RegressionFailed" ? { reduced: bounded(result.input, 4096, clipped) } : {
      initial: bounded(result.initialInput, 4096, clipped),
      reduced: bounded(result.shrunkInput, 4096, clipped)
    }),
    ...(model === undefined ? {} : { model }),
    ...(concurrent === undefined ? {} : { concurrent }),
    ...(reason === undefined ? {} : { reason }),
    ...(failure === undefined ? {} : { failure }),
    ...(cleanup === undefined ? {} : { cleanup }),
    truncated: observed.truncated
  }
}

const reference = "~effect/testing/TestModel/Reference"
const asReference = (value: unknown): string | undefined =>
  typeof value === "object" && value !== null && reference in value && value[reference] === reference &&
    "id" in value && typeof value.id === "number" ?
    `$${value.id}` :
    undefined

const preview = (value: Schema.Json, length = 240) => {
  const text = asReference(value) ?? JSON.stringify(value, (_, entry) => asReference(entry) ?? entry)
  return text.length <= length ? text : text.slice(0, length) + "…"
}

const call = (name: string, args: Schema.Json | undefined) =>
  `${/^[\w.-]+$/.test(name) ? name : JSON.stringify(name)}(${args === undefined ? "" : preview(args)})`

// Only render the inspected data. Never invoke a command's formatter or try
// to reconstruct an executable sequence from the report.
export const example = (kind: Diagnostic["kind"], value: Schema.Json, length: number): string => {
  if (kind === "model" && typeof value === "object" && value !== null && "sequence" in value) {
    const sequence = value.sequence
    if (typeof sequence === "object" && sequence !== null && "steps" in sequence && Array.isArray(sequence.steps)) {
      const calls: Array<string> = []
      for (const step of sequence.steps) {
        const ref = asReference(step?.reference)
        if (!step || typeof step.command !== "string" || ref === undefined) {
          calls.push("…")
          break
        }
        calls.push(`${ref} = ${call(step.command, step.args)}`)
      }
      const text = calls.join(" → ") || "[]"
      return text.length <= length ? text : text.slice(0, length) + "…"
    }
  }
  return preview(value, length)
}

export const summary = (d: Diagnostic): string => {
  const kind = d.kind === "model" ? "Model" : "Property"
  if (d.outcome === "Inconclusive") return "Concurrent check inconclusive: " + d.reason
  if (d.concurrent) return "Concurrent check failed: " + d.failure + " after " + d.runs + " run(s)"
  if (d.reason === "InvalidSearch") return kind + " search needs a direct, sequential check with a positive budget"
  if (d.reason === "StaleCampaign") return kind + " search could not regenerate a campaign input"
  if (d.outcome === "ReplayMismatch") return `${kind} replay failed: ${d.reason}`
  if (d.outcome === "Exhausted") return `${kind} exhausted after ${d.runs} run(s) and ${d.discards} discard(s)`
  if (d.outcome === "FeedbackFailed") return kind + " feedback failed"
  if (d.reason === "Concurrent") {
    if (d.outcome === "SetupFailed") return "Concurrent fixture setup failed"
    if (d.outcome === "CleanupFailed") return "Concurrent fixture cleanup failed"
    if (d.outcome === "AssertionFailed") return "Concurrent assertion failed"
    return "Concurrent operation or specification failed"
  }
  if (d.outcome === "SetupFailed") return kind + " fixture setup failed"
  if (d.outcome === "CleanupFailed") return kind + " cleanup failed"
  const model = d.model
  const where = model === undefined ? "" : model.step === 0 ?
    " at initial invariant" :
    ` at step ${model.step} ${JSON.stringify(model.command)} (${model.phase})`
  const cleanup = d.cleanup?.length ? " (cleanup also failed)" : ""
  return `${kind} falsified${where} after ${d.runs} run(s), ${d.discards} discard(s), ${d.reductions} reduction(s) in ${d.attempts} shrink attempt(s)${cleanup}`
}

export const details = (d: Diagnostic): Array<string> => {
  const lines: Array<string> = []
  const model = d.model
  if (d.concurrent) {
    lines.push("Oracle v1: " + preview(d.concurrent.verdict, 1024))
    for (const operation of d.concurrent.history) lines.push("Call: " + preview(operation, 512))
    lines.push("Schedule: " + preview(d.concurrent.schedule.steps, 1024))
  }
  if (model !== undefined) {
    if (model.exit !== undefined) {
      lines.push(
        `Step ${model.step}: $${model.reference} = ${call(model.command ?? "?", model.args)} → ${model.exit._tag} ${
          preview(model.exit.value)
        }`
      )
    }
    lines.push(`Model: ${model.before === undefined ? "" : preview(model.before) + " → "}${preview(model.after)}`)
  }
  if (d.failure !== undefined) lines.push(`Failure: ${preview(d.failure)}`)
  for (const failure of d.feedback ?? []) lines.push("Feedback failed: " + preview(failure))
  for (const failure of d.cleanup ?? []) lines.push(`Cleanup failed: ${preview(failure)}`)
  if (d.initial !== undefined && d.reductions > 0) lines.push(`Initial input: ${example(d.kind, d.initial, 240)}`)
  if (d.truncated) lines.push("Diagnostic truncated")
  return lines
}

// Keep the optional trace out of Error.message. Telemetry may copy that
// message to several spans before the report ever reaches a renderer.
export const traceLines = (d: Diagnostic): Array<string> => {
  const lines: Array<string> = []
  if (d.trace !== undefined) {
    for (const [index, entry] of d.trace.entries()) {
      lines.push(
        `Shrink ${index + 1}: ${entry.outcome}${
          entry.input === undefined ? "" : " " + example(d.kind, entry.input, 240)
        }`
      )
    }
    if (d.trace.length < d.attempts) lines.push(`… ${d.attempts - d.trace.length} more shrink attempts`)
  }
  return lines
}

// General-purpose error reporters may follow Error.cause and read its
// message. Keep unsafe values only inside the original structured Cause.
export const safeCause = (cause: unknown) => cause instanceof Error && !errorFields(cause) ? undefined : cause
