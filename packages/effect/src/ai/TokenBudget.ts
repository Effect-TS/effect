/**
 * Limits how many tokens a part of a program may spend on language models.
 *
 * A budget is carried in the fiber context, so every model call made inside
 * {@link withBudget} draws from it, including calls made by tool handlers, chat
 * sessions, and child fibers. Budgets nest: a call made under several budgets
 * is charged to all of them.
 *
 * @stability experimental
 * @since 4.2.2
 */
import * as Effect from "../Effect.ts"
import { dual } from "../Function.ts"
import { hasProperty } from "../Predicate.ts"
import * as AiError from "./AiError.ts"
import * as internal from "./internal/tokenBudget.ts"

/**
 * A running count of the tokens spent against a fixed limit.
 *
 * @stability experimental
 * @category models
 * @since 4.2.2
 */
export interface TokenBudget {
  readonly [internal.TypeId]: typeof internal.TypeId
  /**
   * The number of tokens at which further model calls are refused.
   */
  readonly limit: number
  /**
   * The input and output tokens reported by model calls so far.
   */
  readonly used: Effect.Effect<number>
}

/**
 * Creates an unused budget of `limit` tokens.
 *
 * **When to use**
 *
 * Use to cap the cost of one unit of work, such as a request, a job, or a
 * sub-agent.
 *
 * **Details**
 *
 * The count lives as long as the budget value. Reusing a budget across calls to
 * {@link withBudget} keeps counting where it left off.
 *
 * **Example** (Reading what a budget has spent)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { TokenBudget } from "effect/ai"
 *
 * const program = Effect.gen(function*() {
 *   const budget = yield* TokenBudget.make(10_000)
 *   return [budget.limit, yield* budget.used]
 * })
 *
 * Effect.runSync(program) // => [10000, 0]
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.2
 */
export const make = (limit: number): Effect.Effect<TokenBudget> =>
  Effect.sync(() => new internal.TokenBudgetImpl(limit))

/**
 * Charges every language model call made by an effect to a budget.
 *
 * **When to use**
 *
 * Use to stop an agent loop or a tree of sub-agents from spending without
 * bound.
 *
 * **Details**
 *
 * - Once `used` reaches `limit`, the next `generateText`, `generateObject`, or
 *   `streamText` call fails without reaching the provider. The failure is an
 *   `AiError` with a non-retryable `QuotaExhaustedError` reason, which
 *   {@link isExceeded} recognizes.
 * - Usage is the input and output token total reported when a call finishes.
 * - Providing the same budget again in a nested region does not charge twice.
 *
 * **Gotchas**
 *
 * - The limit is checked before a call, so the budget can be overshot by the
 *   calls already running when it is reached.
 * - Calls that fail, are interrupted before finishing, or report no usage are
 *   not counted.
 * - Only services built with `LanguageModel.make` are counted. Embedding,
 *   transcription, and decision models are not.
 * - Consume a stream inside this region. Wrapping only the construction of a
 *   `Stream` does not apply the budget.
 *
 * @stability experimental
 * @category combinators
 * @since 4.2.2
 */
export const withBudget: {
  (budget: TokenBudget): <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  <A, E, R>(self: Effect.Effect<A, E, R>, budget: TokenBudget): Effect.Effect<A, E, R>
} = dual(2, <A, E, R>(self: Effect.Effect<A, E, R>, budget: TokenBudget): Effect.Effect<A, E, R> =>
  Effect.updateService(self, internal.CurrentTokenBudgets, (budgets) => {
    const impl = budget as internal.TokenBudgetImpl
    return budgets.includes(impl) ? budgets : [...budgets, impl]
  }))

/**
 * Checks whether a value is the error raised for an exhausted token budget.
 *
 * **When to use**
 *
 * Use to tell a local budget apart from a provider's account quota, which also
 * uses the `QuotaExhaustedError` reason.
 *
 * @stability experimental
 * @category guards
 * @since 4.2.2
 */
export const isExceeded = (u: unknown): u is AiError.AiError =>
  AiError.isAiError(u) && u.reason._tag === "QuotaExhaustedError" && hasProperty(u.reason.metadata, "tokenBudget")
