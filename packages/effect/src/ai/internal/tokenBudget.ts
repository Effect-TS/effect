import * as Context from "../../Context.ts"
import * as Effect from "../../Effect.ts"
import * as Stream from "../../Stream.ts"
import * as AiError from "../AiError.ts"
import type * as Response from "../Response.ts"
import type { TokenBudget } from "../TokenBudget.ts"

/** @internal */
export const TypeId = "~effect/ai/TokenBudget"

/** @internal */
export class TokenBudgetImpl implements TokenBudget {
  readonly [TypeId]: typeof TypeId = TypeId
  readonly limit: number
  spent = 0

  constructor(limit: number) {
    this.limit = limit
  }

  readonly used: Effect.Effect<number> = Effect.sync(() => this.spent)
}

/** @internal */
export const CurrentTokenBudgets = Context.Reference<ReadonlyArray<TokenBudgetImpl>>(
  "effect/ai/TokenBudget/CurrentTokenBudgets",
  { defaultValue: () => [] }
)

const sum = (...values: ReadonlyArray<number | undefined>) => values.reduce<number>((a, b) => a + (b ?? 0), 0)

const charge = (budgets: ReadonlyArray<TokenBudgetImpl>, part: Response.StreamPartEncoded | Response.PartEncoded) => {
  if (part.type !== "finish") return
  const { inputTokens: input, outputTokens: output } = part.usage
  const tokens = (input.total ?? sum(input.uncached, input.cacheRead, input.cacheWrite)) +
    (output.total ?? sum(output.text, output.reasoning))
  for (const budget of budgets) {
    budget.spent += tokens
  }
}

const check = (budgets: ReadonlyArray<TokenBudgetImpl>, method: string) => {
  const budget = budgets.find((budget) => budget.spent >= budget.limit)
  if (budget === undefined) return Effect.void
  return Effect.fail(AiError.make({
    module: "LanguageModel",
    method,
    reason: new AiError.QuotaExhaustedError({
      description: `Token budget exhausted: used ${budget.spent} of ${budget.limit} tokens`,
      metadata: { tokenBudget: { limit: budget.limit, used: budget.spent } }
    })
  }))
}

/** @internal */
export const guardEffect = <A extends ReadonlyArray<Response.PartEncoded>, E, R>(
  self: Effect.Effect<A, E, R>
): Effect.Effect<A, E | AiError.AiError, R> =>
  Effect.flatMap(CurrentTokenBudgets, (budgets) =>
    budgets.length === 0 ? self : check(budgets, "generateText").pipe(
      Effect.andThen(self),
      Effect.tap((parts) => Effect.sync(() => parts.forEach((part) => charge(budgets, part))))
    ))

/** @internal */
export const guardStream = <A extends Response.StreamPartEncoded, E, R>(
  self: Stream.Stream<A, E, R>
): Stream.Stream<A, E | AiError.AiError, R> =>
  Stream.unwrap(Effect.flatMap(CurrentTokenBudgets, (budgets) =>
    budgets.length === 0 ? Effect.succeed(self) : Effect.as(
      check(budgets, "streamText"),
      Stream.tap(self, (part) => Effect.sync(() => charge(budgets, part)))
    )))
