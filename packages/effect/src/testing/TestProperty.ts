/**
 * Checks properties: that something holds for values drawn from Schemas or
 * `Arbitrary` values, shrinking the first values it does not hold for.
 * {@link check} runs in any test, and `Test.prop` is a test of one property.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Arbitrary from "../Arbitrary.ts"
import * as Cause from "../Cause.ts"
import * as Effect from "../Effect.ts"
import * as Engine from "../internal/arbitrary/runner.ts"
import type * as Layer from "../Layer.ts"
import * as Random from "../Random.ts"
import * as Schema from "../Schema.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"
import * as Campaign from "./internal/campaign.ts"
import * as CheckDiagnostic from "./internal/checkDiagnostic.ts"
import { identify, inputHash } from "./internal/checkIdentity.ts"
import * as Outcome from "./internal/checkOutcome.ts"
import * as Recipe from "./internal/checkRecipe.ts"
import * as CheckReplay from "./internal/checkReplay.ts"
import { concurrent, ConcurrentFailure, Expected } from "./internal/concurrentFailure.ts"
import { idFromKey } from "./internal/ids.ts"
import * as Regression from "./internal/regression.ts"
import { trials } from "./internal/testRandom.ts"
import type * as TestSearch from "./TestSearch.ts"
import * as TestSettings from "./TestSettings.ts"

/**
 * What a property draws its values from: Schemas, whose `Arbitrary` is
 * derived (`Arbitrary.schema`), or `Arbitrary` values, in a tuple or a
 * record.
 *
 * @stability unstable
 * @category properties
 * @since 4.3.0
 */
export type Arbitraries =
  | ReadonlyArray<Schema.Schema<any> | Arbitrary.Arbitrary<any>>
  | { readonly [name: string]: Schema.Schema<any> | Arbitrary.Arbitrary<any> }

/**
 * The values a property draws from {@link Arbitraries}: a tuple or a record
 * of the same shape.
 *
 * @stability unstable
 * @category properties
 * @since 4.3.0
 */
export type ArbitraryValues<Arbs extends Arbitraries> = {
  -readonly [K in keyof Arbs]: Arbs[K] extends Schema.Schema<infer A> ? A
    : Arbs[K] extends Arbitrary.Arbitrary<infer A> ? A
    : never
}

/**
 * Give each nested check a unique `name` to make it addressable by the CLI.
 * Direct `Test.prop` and `Test.model` checks already have an implicit identity.
 * Change `revision` when a generator or its assertion becomes incompatible.
 * Set `traceShrinks` to keep the first 24 shrink decisions with bounded
 * examples on failure. Skipped replay siblings are not evaluated.
 * Set `search` on a direct declaration or standalone check for an experimental
 * sequential campaign. Use `TestSearch.cover` for property feedback.
 *
 * @stability unstable
 * @category properties
 * @since 4.3.0
 */
export interface Options extends Arbitrary.CheckOptions {
  readonly name?: string | undefined
  readonly revision?: string | undefined
  readonly search?: TestSearch.Options | undefined
  readonly traceShrinks?: boolean | undefined
}

/**
 * A fixture isolates every evaluation, including saved inputs and shrinking.
 * A codec decodes explicitly imported examples independently of the generator.
 *
 * @stability unstable
 * @category properties
 * @since 4.3.0
 */
export interface PropertyOptions<Arbs extends Arbitraries, Out = never, E = never, In = never> extends Options {
  readonly fixture?: Layer.Layer<Out, E, In> | undefined
  readonly exampleCodec?: Schema.Codec<NoInfer<Readonly<ArbitraryValues<Arbs>>>, unknown> | undefined
}

/**
 * Bounded details of a failed check. Attempts count inspected candidates,
 * including discards and skipped siblings on replay. Reductions count the
 * accepted candidates. Model steps start at one, with zero reserved for the
 * initial invariant. Interruption propagates through the ordinary test cause.
 *
 * @stability unstable
 * @category properties
 * @since 4.3.0
 */
export const Diagnostic = CheckDiagnostic.Diagnostic

const Input = Schema.Json.pipe(Schema.decodeTo(
  Schema.Unknown,
  SchemaTransformation.transform({
    decode: (value): unknown => value,
    encode: (input) => CheckDiagnostic.bounded(input)
  })
))

const Defect = Schema.Defect({ includeStack: true }).pipe(
  Schema.decodeTo(
    Schema.Unknown,
    SchemaTransformation.transform({
      decode: (value) => value,
      encode: (error) => CheckDiagnostic.wireError(error)
    })
  )
)

// A key of a path, as JSON holds it: a symbol crosses as its description
const PathSegment = Schema.Union([Schema.String, Schema.Number]).pipe(
  Schema.decodeTo(
    Schema.PropertyKey,
    SchemaTransformation.transform({
      decode: (key): PropertyKey => key,
      encode: (key) => typeof key === "symbol" ? String(key) : key
    })
  )
)

// The cause a property failed with: a guard in the process it failed in, so
// a `CheckError` holds that very cause, and its encoding across a process
// boundary
const PropertyCause = Schema.Cause(Defect, Defect).pipe(
  Schema.decodeTo(
    Schema.declare(Cause.isCause, { expected: "Cause" }),
    SchemaTransformation.transform({ decode: (cause) => cause, encode: (cause) => cause })
  )
)

const Falsified = Schema.TaggedStruct("Falsified", {
  initialInput: Input,
  shrunkInput: Input,
  failure: Schema.Union([
    Schema.TaggedStruct("ReturnedFalse", {}),
    Schema.TaggedStruct("PropertyError", { error: PropertyCause })
  ]),
  runs: Schema.Number,
  discards: Schema.Number,
  shrinks: Schema.Number,
  replay: Schema.NullOr(Schema.String)
})

const RegressionFailed = Schema.TaggedStruct("RegressionFailed", {
  input: Input,
  failure: Falsified.fields.failure
})
const isRegressionFailed = Schema.is(RegressionFailed)

const Exhausted = Schema.TaggedStruct("Exhausted", {
  runs: Schema.Number,
  discards: Schema.Number,
  seed: Schema.Union([Schema.String, Schema.Number]),
  diagnostics: Schema.Array(
    Schema.Union([
      Schema.TaggedStruct("UnsupportedPattern", {
        path: Schema.Array(PathSegment),
        source: Schema.String,
        flags: Schema.String
      }),
      Schema.TaggedStruct("InsufficientLength", {
        path: Schema.Array(PathSegment),
        minimum: Schema.Number,
        length: Schema.Number
      })
    ])
  )
})

const EvaluationFailed = Schema.TaggedStruct("EvaluationFailed", {
  reason: Schema.Literals(["SetupFailed", "CleanupFailed", "OperationFailed", "AssertionFailed", "FeedbackFailed"]),
  error: PropertyCause,
  runs: Schema.Number,
  discards: Schema.Number
})

const FeedbackFailed = Schema.TaggedStruct("FeedbackFailed", {
  runs: Schema.Number,
  discards: Schema.Number
})

const Inconclusive = Schema.TaggedStruct("Inconclusive", {
  reason: Schema.String,
  runs: Schema.Number,
  discards: Schema.Number
})

const ReplayMismatch = Schema.TaggedStruct("ReplayMismatch", {
  reason: Schema.Literals([
    "AttemptDiscarded",
    "PropertyPassed",
    "ShrinkPathUnavailable",
    "ShrinkPassed",
    "InvalidReplay",
    "UnsupportedVersion",
    "ReplayLimit",
    "DuplicateCheck",
    "CheckChanged",
    "CheckNotReached",
    "LegacyEvidence",
    "InputOrFailureChanged",
    "InvalidSearch",
    "StaleCampaign",
    "StaleSchedule",
    "StaleRegression",
    "InvalidCheckName"
  ])
})

/**
 * A property checked with {@link check} failed or could not be evaluated.
 *
 * **Details**
 *
 * Use `isViolation` to distinguish a counterexample from failed setup,
 * cleanup, feedback, generation or replay. Only addressable counterexamples
 * with complete evidence provide a `check` for exact replay. The structured
 * failure retains the original cause locally. Reports carry bounded JSON.
 *
 * @stability unstable
 * @category properties
 * @since 4.3.0
 */
export class CheckError extends Schema.TaggedError<CheckError>("effect/testing/TestProperty/CheckError")(
  "CheckError",
  {
    result: Schema.Union([
      Falsified,
      RegressionFailed,
      Exhausted,
      ReplayMismatch,
      Inconclusive,
      FeedbackFailed,
      EvaluationFailed
    ]),
    diagnostic: Schema.optional(Diagnostic),
    check: Schema.optional(CheckReplay.Check),
    reproduced: Schema.optional(Schema.Boolean),
    regression: Schema.optional(Schema.String),
    cause: Schema.optional(Defect)
  }
) {
  /** Only a clean counterexample can satisfy an expected failure. */
  get isViolation(): boolean {
    return (this.result._tag === "Falsified" || this.result._tag === "RegressionFailed") &&
      eligibleViolation(this.diagnostic)
  }

  override get message(): string {
    const result = this.result
    if (result._tag === "ReplayMismatch" && this.regression) {
      return `Stale regression ${this.regression}: ${result.reason}`
    }
    const diagnostic = this.diagnostic
    if (diagnostic !== undefined) {
      const lines = [CheckDiagnostic.summary(diagnostic), ...CheckDiagnostic.details(diagnostic)]
      if (this.regression) lines.unshift("Saved regression " + this.regression)
      if (result._tag === "Falsified" || result._tag === "RegressionFailed") {
        if (diagnostic.reduced !== undefined) {
          lines.push(`Shrunk input: ${CheckDiagnostic.example(diagnostic.kind, diagnostic.reduced, 1200)}`)
        }
        if (result.failure._tag === "ReturnedFalse") lines.push("It returned false")
        if (result._tag === "Falsified" && result.replay === null) {
          lines.push("Replay unavailable")
        } else if (
          this.isViolation && result._tag === "Falsified" && result.replay !== null &&
          diagnostic.reason !== "Concurrent" &&
          result.replay.length <= 1024
        ) {
          lines.push(`Replay: ${result.replay}`)
        }
      }
      if (result._tag === "Exhausted") {
        lines.push(Arbitrary.formatCheckFailure(result)?.split("\n").slice(1).join("\n").slice(0, 1024) ?? "")
      }
      return lines.join("\n")
    }
    if (result._tag === "EvaluationFailed") return result.reason
    if (result._tag === "FeedbackFailed") return "Check feedback failed"
    if (result._tag === "Inconclusive") return "Concurrent check inconclusive: " + result.reason
    if (result._tag === "RegressionFailed") return "Saved regression failed"
    if (result._tag === "ReplayMismatch") return `Property replay failed: ${result.reason}`
    if (result._tag === "Exhausted") return Arbitrary.formatCheckFailure(result) ?? result._tag
    return [
      `Property falsified after ${result.runs} run(s) and ${result.shrinks} shrink(s)`,
      `Shrunk input: ${JSON.stringify(CheckDiagnostic.bounded(result.shrunkInput), null, 2)}`,
      ...(result.failure._tag === "ReturnedFalse" ? ["It returned false"] : []),
      result.replay === null ? "Replay unavailable" : `Replay: ${result.replay}`
    ].join("\n")
  }
}

const eligibleViolation = (diagnostic: typeof Diagnostic.Type | undefined) =>
  diagnostic?.outcome === "Falsified" && !diagnostic.cleanup && !diagnostic.feedback

// Keep setup, operation, feedback and release failures distinct from violations.
// Never expose a generator recipe for an evaluation that could not run.
const checkedResult = (
  result: typeof Falsified.Type | typeof RegressionFailed.Type,
  diagnostic: typeof Diagnostic.Type
): CheckError["result"] => {
  const reason = diagnostic.outcome
  if (
    result.failure._tag === "PropertyError" && (reason === "SetupFailed" || reason === "CleanupFailed" ||
      reason === "OperationFailed" || reason === "AssertionFailed" || reason === "FeedbackFailed")
  ) {
    return {
      _tag: "EvaluationFailed",
      reason,
      error: result.failure.error,
      runs: diagnostic.runs,
      discards: diagnostic.discards
    }
  }
  return result
}

const isFalsified = Schema.is(Falsified)

const toArbitrary = (input: Schema.Schema<any> | Arbitrary.Arbitrary<any>): Arbitrary.Arbitrary<any> =>
  Arbitrary.isArbitrary(input) ? input : Arbitrary.schema(input as Schema.Schema<any>)

/**
 * Checks that a property holds for values drawn from `arbitraries`, and shrinks
 * the first values it does not hold for.
 *
 * **Details**
 *
 * The property holds when it returns `true` or nothing, as an `Effect` or a
 * generator function may too. Returning `false`, failing or throwing falsifies
 * it, and the check fails with a {@link CheckError}. Values are drawn from the
 * current random generator, so a test's `seed` option replays them. How many values it
 * tries and how far it shrinks come from the test's settings (`TestSettings`,
 * `runs` and `shrinks` options), unless `options` say.
 *
 * With TestRandom, each attempt starts an independent stream. Its fixture,
 * property and releases share that stream. Shrinks and replay restart it
 * with the same seed and fed prefix. An implicit generation seed consumes
 * one outer integer during search. Custom Random services are inherited
 * unchanged and must supply their own determinism.
 *
 * **Example** (Checking a property in a test)
 *
 * ```ts
 * import { Schema } from "effect"
 * import { Test, TestProperty } from "effect/testing"
 *
 * const spec = Test.test("addition commutes")(function*() {
 *   yield* TestProperty.check([Schema.Int, Schema.Int], ([a, b]) => a + b === b + a)
 * })
 * ```
 *
 * @stability unstable
 * @category properties
 * @since 4.3.0
 */
export const check: {
  <
    const Arbs extends Arbitraries,
    Eff extends Effect.Effect<any, any, any>,
    O extends [options?: PropertyOptions<Arbs, never, unknown, unknown> | undefined]
  >(
    arbitraries: Arbs,
    property: (values: ArbitraryValues<Arbs>) => Generator<Eff, boolean | void, never>,
    ...options: O
  ): Effect.Effect<
    void,
    CheckError,
    Outcome.Requirements<
      [Eff] extends [never] ? never : [Eff] extends [Effect.Effect<infer _A, infer _E, infer R>] ? R : never,
      O[0]
    >
  >
  <
    const Arbs extends Arbitraries,
    O extends [options?: PropertyOptions<Arbs, never, unknown, unknown> | undefined],
    E = never,
    R = never
  >(
    arbitraries: Arbs,
    property: (values: ArbitraryValues<Arbs>) => boolean | void | Effect.Effect<boolean | void, E, R>,
    ...options: O
  ): Effect.Effect<void, CheckError, Outcome.Requirements<R, O[0]>>
} = (
  arbitraries: Arbitraries,
  property: (values: any) => unknown,
  options?: PropertyOptions<any, any, any, any>
): Effect.Effect<void, CheckError, any> => {
  const run = Outcome.evaluator(property, options?.fixture)
  return Effect.gen(function*() {
    const arbitrary = Arbitrary.all(
      Array.isArray(arbitraries)
        ? arbitraries.map(toArbitrary)
        : Object.fromEntries(Object.entries(arbitraries).map(([key, input]) => [key, toArbitrary(input)]))
    )
    const settings = yield* TestSettings.CurrentSettings
    const test = yield* CheckReplay.CurrentTest
    const { addressable, kind, direct } = CheckReplay.identity(options)
    const observed = CheckDiagnostic.observer(options?.traceShrinks === true)
    const failure = (result: typeof ReplayMismatch.Type | typeof Exhausted.Type | typeof FeedbackFailed.Type) =>
      new CheckError({
        result,
        diagnostic: CheckDiagnostic.describe(kind, result, observed)
      })
    const mismatch = (reason: typeof ReplayMismatch.Type["reason"]) => failure({ _tag: "ReplayMismatch", reason })
    const name = options?.name
    if (name === "") return yield* mismatch("InvalidCheckName")
    const state = test && addressable ? CheckReplay.state(test, name !== undefined) : undefined
    if (state && name !== undefined) {
      if (state.names.has(name)) return yield* mismatch("DuplicateCheck")
      state.names.add(name)
    }
    const target = state?.target
    const selected = target !== undefined && target.check.name === name
    if (direct && target && !selected) return yield* mismatch("CheckChanged")
    if (selected && state) {
      if (++state.matches !== 1) return yield* mismatch("DuplicateCheck")
      if (target.check.kind !== kind || target.check.revision !== options?.revision) {
        return yield* mismatch("CheckChanged")
      }
    }
    const scheduled = options !== undefined && concurrent in options
    const trial = trials(yield* Random.Random)
    const evaluate = (input: unknown, seed: string | number, attempt: number, schedule?: Recipe.Schedule) => {
      const body = run(input)
      const effect = trial ? trial(body, seed, attempt) : body
      return schedule ? Effect.provideService(effect, Expected, schedule) : effect
    }
    observed.shouldShrink = (error) =>
      Cause.isCause(error) &&
      Outcome.classify(kind, error, scheduled) === "Falsified"
    const inconclusive = (error: ConcurrentFailure, runs: number, discards: number) => {
      const verdict = error.report.verdict
      const reason = verdict._tag === "Inconclusive" ? verdict.reason : error.message
      const result = { _tag: "Inconclusive", reason, runs, discards } as const
      const concurrent = CheckDiagnostic.history(error, () => {
        observed.truncated = true
      })
      return new CheckError({
        result,
        diagnostic: { ...CheckDiagnostic.describe(kind, result, observed), concurrent }
      })
    }
    if (state?.regressions) {
      for (const item of state.regressions) {
        if (item.name !== name) continue
        if (options?.replay !== undefined) {
          state.matches++
          continue
        }
        const regression = idFromKey(Regression.canonical(item))
        const stale = (reason: typeof ReplayMismatch.Type["reason"]) => {
          return new CheckError({ result: { _tag: "ReplayMismatch", reason }, regression })
        }
        // A portable example may deliberately span generator revisions.
        if (
          item.kind !== kind ||
          (("recipe" in item || item.revision !== undefined) && item.revision !== options?.revision)
        ) {
          return yield* stale("CheckChanged")
        }
        let value: unknown
        let recipe: Recipe.Recipe | undefined
        if ("recipe" in item) {
          const data = Recipe.decode(item.recipe)
          if (typeof data === "string") return yield* stale(data)
          recipe = data
          if (scheduled !== (data.schedule !== undefined)) return yield* stale("StaleSchedule")
          const generated = yield* Engine.regenerate(arbitrary, Recipe.generator(data))
          if (generated._tag === "ReplayMismatch") return yield* stale(generated.reason)
          value = generated.current.value
          if (inputHash(value) !== item.inputHash) return yield* stale("InputOrFailureChanged")
        } else {
          value = yield* Effect.try({
            try: () => {
              if (kind === "model") return CheckReplay.modelExample(options ?? {}, item.example)
              if (!options?.exampleCodec) throw new Error("Missing example codec")
              return Schema.decodeUnknownSync(options.exampleCodec, { onExcessProperty: "error" })(item.example)
            },
            catch: () => stale("StaleRegression")
          })
        }
        const outcome = yield* recipe ? evaluate(value, recipe.seed, recipe.attempt, recipe.schedule) : run(value)
        if (outcome._tag !== "Passed") {
          const cause = outcome._tag === "PropertyError" ? Cause.squash(outcome.error) : undefined
          if (cause instanceof ConcurrentFailure && cause.report.verdict._tag === "Inconclusive") {
            if (cause.report.verdict.reason === "StaleSchedule") return yield* stale("StaleSchedule")
            return yield* inconclusive(cause, 1, 0)
          }
          const result = { _tag: "RegressionFailed", input: value, failure: outcome } as const
          if (!isRegressionFailed(result)) return yield* Effect.die(new Error("Invalid regression failure"))
          const diagnostic = CheckDiagnostic.describe(kind, result, observed, scheduled)
          return yield* new CheckError({
            regression,
            result: checkedResult(result, diagnostic),
            diagnostic,
            cause: result.failure._tag === "PropertyError"
              ? CheckDiagnostic.safeCause(Cause.squash(result.failure.error))
              : undefined
          })
        }
        state.matches++
      }
    }
    const search = selected || options?.replay !== undefined ? undefined : options?.search
    const config = {
      maxShrinks: settings.shrinks,
      size: settings.size,
      ...options,
      runs: options?.runs ?? settings.runs,
      ...(selected ? { replay: target.recipe } : {})
    }
    const searchError = (reason: "InvalidSearch" | "StaleCampaign") => mismatch(reason)
    if (search && test && !direct) return yield* searchError("InvalidSearch")
    const replay = config.replay
    let schedule: Recipe.Schedule | undefined
    if (replay === null) return yield* mismatch("InvalidReplay")
    if (replay !== undefined) {
      const data = Recipe.decode(replay)
      if (typeof data === "string") return yield* mismatch(data)
      if (scheduled !== (data.schedule !== undefined)) return yield* mismatch("StaleSchedule")
      schedule = data.schedule
      if (schedule) config.replay = Recipe.generator(data)
    }
    const evaluateCase = (input: unknown, seed: string | number, attempt: number, phase: Engine.Phase) =>
      evaluate(input, seed, attempt, phase === "Terminal" ? schedule : undefined)
    const outcome = yield* search
      ? Effect.mapError(
        Campaign.check(arbitrary, evaluateCase, config, observed, search, settings.timeout, inputHash),
        searchError
      )
      : Engine.checkEvaluated(arbitrary, evaluateCase, config, observed)
    if (outcome._tag === "Passed") {
      if (observed.feedback) return yield* failure({ ...outcome, _tag: "FeedbackFailed" })
      return
    }
    if (outcome._tag !== "Falsified") return yield* failure(outcome)
    // The engine propagates interruption and returns the Cause that evaluate captured.
    if (!isFalsified(outcome)) return yield* Effect.die(new Error("Invalid property failure"))
    const cause = outcome.failure._tag === "PropertyError" ? Cause.squash(outcome.failure.error) : undefined
    let result = replay === undefined ? outcome : { ...outcome, replay }
    if (scheduled && cause instanceof ConcurrentFailure) {
      if (cause.report.verdict._tag === "Inconclusive") {
        if (cause.report.verdict.reason === "StaleSchedule") return yield* mismatch("StaleSchedule")
        return yield* inconclusive(cause, outcome.runs, outcome.discards)
      }
      if (config.replay === undefined && outcome.replay !== null) {
        const recipe = Recipe.decode(outcome.replay)
        if (typeof recipe === "string") return yield* mismatch(recipe)
        result = { ...outcome, replay: Recipe.tryEncode({ ...recipe, schedule: cause.report.schedule }) }
      }
    }
    const diagnostic = CheckDiagnostic.describe(kind, result, observed, scheduled)
    const eligible = eligibleViolation(diagnostic)
    const check =
      result.replay !== null && eligible && addressable && (!scheduled || cause instanceof ConcurrentFailure)
        ? identify(kind, options, result, cause) :
        undefined
    if (selected && eligible && target.check.evidence !== CheckReplay.evidenceVersion) {
      return yield* mismatch("LegacyEvidence")
    }
    if (
      selected && eligible &&
      (!check || target.check.fingerprint !== check.fingerprint || target.check.phase !== check.phase ||
        (target.check.inputHash !== undefined && target.check.inputHash !== check.inputHash))
    ) return yield* mismatch("InputOrFailureChanged")
    return yield* new CheckError({
      result: checkedResult(result, diagnostic),
      diagnostic,
      check,
      cause: CheckDiagnostic.safeCause(cause),
      ...(selected && check ? { reproduced: true } : {})
    })
  })
}
