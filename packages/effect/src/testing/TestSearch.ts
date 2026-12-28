/**
 * Experimental, opt-in search for a single property or model. The ordinary
 * checker does not collect coverage. Exact replay needs only its recipe.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Schema from "../Schema.ts"
import * as Search from "./internal/search.ts"
import * as TestAnnotation from "./TestAnnotation.ts"

/**
 * Coordinates of a passing input. Supply only inputs for the same declaration
 * and revision. The checker validates their fingerprints and measures them again.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Input {
  readonly recipe: string
  readonly inputHash: string
}

/**
 * One sequential campaign. The reported strategy reflects mutations actually
 * attempted. Without useful feedback, the checker continues at random.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Summary = Schema.Struct({
  strategy: Schema.Literals(["random", "choices", "commands"]),
  runs: Schema.Number,
  discards: Schema.Number,
  features: Schema.Number,
  corpus: Schema.Number,
  imported: Schema.Number,
  mutations: Schema.Number,
  commandMutations: Schema.Number,
  reason: Schema.Literals(["runs", "time", "exhausted", "failure", "interrupted", "stale"])
})

/**
 * Counts exclude saved regressions, shrink attempts and replay.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Summary = typeof Summary.Type

/**
 * Select a strategy on a direct declaration or standalone check. Use a fixed
 * seed and runs for deterministic comparisons. An optional live time limit
 * stops between draws. The runner reserves the last fifth of its deadline
 * for reduction and cleanup. Imported inputs consume the same run budget.
 * Without command boundaries, commands falls back to choice mutation.
 * onFeatures receives opaque feature keys for passing draws, for example
 * to remeasure a single input when saving a campaign.
 * The corpus contains at most 64 interesting passing inputs.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Options {
  readonly strategy: "random" | "choices" | "commands"
  readonly initial?: ReadonlyArray<Input> | undefined
  readonly onCorpus?: ((corpus: ReadonlyArray<Input>) => void) | undefined
  readonly onFeatures?: ((keys: ReadonlyArray<string>) => void) | undefined
  readonly onSummary?: ((summary: Summary) => void) | undefined
  readonly timeLimitMs?: number | undefined
}

/**
 * Command mutation splices recorded decisions and regenerates the sequence.
 * Choose stable categories such as "empty" or "full" for stateBucket.
 * Never include identifiers or argument values in the categories.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface ModelOptions<M> extends Options {
  readonly stateBucket?: ((model: M) => string) | undefined
}

/**
 * Record a low-cardinality category during evaluation. Calls outside an
 * active evaluation have no effect. Labels stay local to the campaign.
 *
 * @stability unstable
 * @category coverage
 * @since 4.3.0
 */
export const cover: (category: string) => void = Search.cover

/**
 * Instrument an application branch. Returns the original condition and
 * counts hits in powers of two within the currently evaluating Effect fiber.
 *
 * @stability unstable
 * @category coverage
 * @since 4.3.0
 */
export const edge: <A>(site: string, value: A) => A = Search.edge

/**
 * Campaign statistics carried in the test result.
 *
 * @stability unstable
 * @category reporting
 * @since 4.3.0
 */
export const summary: TestAnnotation.TestAnnotation<Summary> = TestAnnotation.make<Summary>("effect/testing/search", {
  schema: Summary,
  initial: {
    strategy: "random",
    runs: 0,
    discards: 0,
    features: 0,
    corpus: 0,
    imported: 0,
    mutations: 0,
    commandMutations: 0,
    reason: "runs"
  },
  combine: (_, latest) => latest,
  render: (s) =>
    `search ${s.strategy} (${s.reason}) ${s.runs} evaluations, ${s.discards} discards, ${s.features} features, ${s.corpus} retained`
})
