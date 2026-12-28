import type * as Arbitrary from "../../Arbitrary.ts"
import * as Clock from "../../Clock.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import { Guidance } from "../../internal/arbitrary/guidance.ts"
import * as Engine from "../../internal/arbitrary/runner.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import * as TestSearch from "../TestSearch.ts"
import type { Observer } from "./checkDiagnostic.ts"
import * as Search from "./search.ts"

const publish = (guide: Guidance, search: TestSearch.Options, reason: TestSearch.Summary["reason"]) => {
  const summary: TestSearch.Summary = {
    strategy: guide.commandMutations ? "commands" : guide.mutations ? "choices" : "random",
    runs: guide.runs,
    discards: guide.discards,
    features: guide.features.size,
    corpus: guide.corpus.length,
    imported: guide.imported,
    mutations: guide.mutations,
    commandMutations: guide.commandMutations,
    reason
  }
  return Effect.map(TestAnnotation.record(TestSearch.summary, summary), () => search.onSummary?.(summary))
}

export const check = Effect.fnUntraced(function*<A, E, R>(
  arbitrary: Arbitrary.Arbitrary<A>,
  run: Engine.Evaluator<A, E, R>,
  config: Arbitrary.CheckOptions & { readonly runs: number },
  observed: Observer,
  search: TestSearch.Options,
  timeout: Duration.Duration,
  fingerprint: (value: unknown) => string
) {
  const limit = search.timeLimitMs
  if (
    Search.active() || (config.concurrency ?? 1) !== 1 ||
    !["random", "choices", "commands"].includes(search.strategy) ||
    !Number.isSafeInteger(config.runs) || config.runs < 1 ||
    (limit !== undefined && (!Number.isFinite(limit) || limit <= 0))
  ) {
    return yield* Effect.fail("InvalidSearch" as const)
  }
  let expired = () => false
  if (limit !== undefined) {
    const clock = Clock.Clock.defaultValue()
    const now = clock.monotonicTimeNanosUnsafe()
    const started = (yield* TestAnnotation.CurrentRecorder).startedAt
    const remaining = started === undefined ?
      Infinity :
      Duration.toMillis(timeout) * 0.8 - Math.max(0, Number(clock.currentTimeNanosUnsafe() - started) / 1e6)
    const budgetNanos = Math.floor(Math.min(remaining, limit) * 1e6)
    expired = () => Number(clock.monotonicTimeNanosUnsafe() - now) >= budgetNanos
  }
  const protect = <T>(callback?: (value: T) => void) =>
    callback && ((value: T) => {
      try {
        callback(value)
      } catch (error) {
        const errors = observed.feedback ??= []
        if (errors.length < 4) errors.push(error)
        else observed.truncated = true
      }
    })
  const callbacks = {
    ...search,
    onFeatures: protect(search.onFeatures),
    onSummary: protect(search.onSummary),
    onCorpus: protect(search.onCorpus)
  }
  const guide = yield* Effect.try({
    try: () => new Guidance(callbacks, fingerprint, expired),
    catch: () => "StaleCampaign" as const
  })
  const execute = Engine.checkEvaluated(
    arbitrary,
    (values, seed, attempt, phase) => {
      const body = run(values, seed, attempt, phase)
      return guide.recording ? Search.collect(guide, body) : body
    },
    config,
    observed,
    guide
  )
  const result = yield* Effect.onInterrupt(Search.within(execute), () => publish(guide, callbacks, "interrupted"))
  yield* publish(
    guide,
    callbacks,
    guide.stale ? "stale" : guide.timed ?
      "time" :
      result._tag === "Passed"
      ? "runs"
      : result._tag === "Exhausted"
      ? "exhausted"
      : "failure"
  )
  if (guide.stale) return yield* Effect.fail("StaleCampaign" as const)
  callbacks.onCorpus?.(guide.exported)
  return result
})
