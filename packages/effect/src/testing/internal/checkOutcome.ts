import * as Cause from "../../Cause.ts"
import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import { type Evaluation, hasFailureKey } from "../../internal/arbitrary/runner.ts"
import * as Layer from "../../Layer.ts"
import * as Predicate from "../../Predicate.ts"
import type * as Scope from "../../Scope.ts"
import type * as TestModel from "../TestModel.ts"
import { ConcurrentFailure } from "./concurrentFailure.ts"
import { errorFields } from "./inspection.ts"

type Stage = "Setup" | "Body" | "Operation" | "Cleanup" | "Feedback"

const Origin = Context.Reference<Stage | undefined>("effect/testing/checkStage", { defaultValue: () => undefined })

const origin = (reason: Cause.Reason<unknown>) => Context.get(Cause.reasonAnnotations(reason), Origin)

export const mark = <E>(cause: Cause.Cause<E>, stage: Stage) =>
  Cause.annotate(cause, Context.make(Origin, stage), { overwrite: false })

export const at = <A, E, R>(effect: Effect.Effect<A, E, R>, stage: Stage) =>
  Effect.catchCause(effect, (cause) => Effect.failCause(mark(cause, stage)))

// Distribute over every possible layer. When a fixture is absent, the
// caller must still supply all dependencies of the check.
type WithLayer<R, L> = L extends Layer.Layer<infer Out, infer _E, infer In> ? Exclude<R, Out> | Exclude<In, Scope.Scope>
  : R

export type Requirements<R, O> = O extends object ? "fixture" extends keyof O ? WithLayer<R, O["fixture"]> : R
  : R

const passed = Effect.succeed({ _tag: "Passed" } as const)
const returnedFalse = Effect.succeed({ _tag: "ReturnedFalse" } as const)
const success = (value: unknown): Effect.Effect<Evaluation<never>> => value === false ? returnedFalse : passed

// Classify the whole Cause once. Interruptions, including any accompanying
// cleanup defects, must still escape the property engine.
const failure = (cause: Cause.Cause<unknown>): Effect.Effect<Evaluation<Cause.Cause<unknown>>> => {
  if (Cause.hasInterrupts(cause)) {
    return Effect.failCause(Cause.fromReasons<never>(
      cause.reasons.filter((reason): reason is Cause.Die | Cause.Interrupt => reason._tag !== "Fail")
    ))
  }
  return Effect.succeed({ _tag: "PropertyError", error: cause })
}

const handlers = { onSuccess: success, onFailure: failure }

// A property's outcome for some values: it holds when it returns or produces
// `true` or nothing, and it is falsified by `false`, a failure, a defect such
// as a failed assertion, or a generator function that throws
const evaluateRaw = <A>(
  property: (values: A) => unknown,
  values: A
): Effect.Effect<unknown, unknown, any> =>
  Effect.suspend(() => {
    const output = property(values)
    return Effect.isEffect(output)
      ? output
      : Predicate.hasProperty(output, "next") && Predicate.isFunction(output.next)
      ? Effect.gen(() => output as Generator<Effect.Effect<unknown, unknown, any>, unknown, never>)
      : Effect.succeed(output)
  })

// Only the command interpreter registers these. A user fixture can fail
// with any value, including a lookalike with getters or malformed steps.
export const isModelFailure = (error: unknown): error is TestModel.CommandsFailure<unknown> =>
  hasFailureKey(error) && "_tag" in error && error._tag === "CommandsFailure"

export const classify = (
  kind: "model" | "property",
  cause: Cause.Cause<unknown>,
  scheduled: boolean
) => {
  const primary = Cause.squash(cause)
  const stage = cause.reasons.length ? origin(cause.reasons[0]) : undefined
  if (stage === "Setup") return "SetupFailed"
  if (stage === "Cleanup") return "CleanupFailed"
  if (stage === "Feedback") return "FeedbackFailed"
  if (primary instanceof ConcurrentFailure) {
    return primary.report.verdict._tag === "Inconclusive"
      ? "Inconclusive"
      : "Falsified"
  }
  if (scheduled) {
    return primary instanceof Error && errorFields(primary)?.name === "AssertionError"
      ? "AssertionFailed"
      : "OperationFailed"
  }
  if (kind === "model" && !isModelFailure(primary)) return "CleanupFailed"
  return "Falsified"
}

export const evaluator = <A, Out, E, In>(property: (value: A) => unknown, fixture?: Layer.Layer<Out, E, In>) => {
  if (fixture === undefined) {
    return (value: A) => Effect.matchCauseEffect(evaluateRaw(property, value), handlers)
  }
  // Mark the body before scope closure appends release failures. Keep
  // the normalized boolean exit observable by fixture finalizers.
  return (value: A) => {
    let entered = false
    const run = Effect.scoped(Effect.provide(
      Effect.suspend(() => {
        entered = true
        return at(Effect.map(evaluateRaw(property, value), (result) => result !== false), "Body")
      }),
      Layer.fresh(fixture)
    ))
    return Effect.matchCauseEffect(run, {
      onSuccess: success,
      onFailure: (cause) => failure(mark(cause, entered ? "Cleanup" : "Setup"))
    })
  }
}
