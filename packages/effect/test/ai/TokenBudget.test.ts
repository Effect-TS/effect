import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Latch, Stream } from "effect"
import { AiError, Chat, LanguageModel, type Response, TokenBudget, Tool, Toolkit } from "effect/ai"
import * as TestUtils from "./utils.ts"

const finish = (input: number, output: number): Response.FinishPartEncoded => ({
  type: "finish",
  reason: "stop",
  usage: {
    inputTokens: { total: input, uncached: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: undefined, reasoning: undefined }
  }
})

// Counts the requests that reach a provider reporting 100 tokens per call.
const provider = () => {
  const calls = { count: 0 }
  const options = {
    generateText: () => {
      calls.count++
      return [finish(60, 40)]
    },
    streamText: () => {
      calls.count++
      return [finish(60, 40)]
    }
  }
  return { calls, options }
}

const generate = LanguageModel.generateText({ prompt: "hi" })

describe("TokenBudget", () => {
  it.effect("refuses calls once the limit is reached", () => {
    const { calls, options } = provider()
    return Effect.gen(function*() {
      const budget = yield* TokenBudget.make(200)
      const error = yield* generate.pipe(Effect.repeat({ times: 5 }), TokenBudget.withBudget(budget), Effect.flip)

      assert.strictEqual(calls.count, 2)
      assert.strictEqual(yield* budget.used, 200)
      assert.isTrue(TokenBudget.isExceeded(error))
      assert.strictEqual(error.reason._tag, "QuotaExhaustedError")
      assert.isFalse(error.isRetryable)
      assert.strictEqual(
        error.message,
        "LanguageModel.generateText: Token budget exhausted: used 200 of 200 tokens"
      )
    }).pipe(TestUtils.withLanguageModel(options))
  })

  it.effect("does not count calls made outside the budget", () => {
    const { options } = provider()
    return Effect.gen(function*() {
      const budget = yield* TokenBudget.make(100)
      yield* TokenBudget.withBudget(generate, budget)
      yield* generate

      assert.strictEqual(yield* budget.used, 100)
    }).pipe(TestUtils.withLanguageModel(options))
  })

  it.effect("applies to streams", () => {
    const { calls, options } = provider()
    return Effect.gen(function*() {
      const budget = yield* TokenBudget.make(100)
      const stream = Stream.runDrain(LanguageModel.streamText({ prompt: "hi" }))
      yield* TokenBudget.withBudget(stream, budget)
      const error = yield* Effect.flip(TokenBudget.withBudget(stream, budget))

      assert.isTrue(TokenBudget.isExceeded(error))
      assert.strictEqual(calls.count, 1)
      assert.strictEqual(yield* budget.used, 100)
    }).pipe(TestUtils.withLanguageModel(options))
  })

  it.effect("applies to chat sessions", () => {
    const { calls, options } = provider()
    return Effect.gen(function*() {
      const budget = yield* TokenBudget.make(100)
      const chat = yield* Chat.empty
      yield* TokenBudget.withBudget(chat.generateText({ prompt: "one" }), budget)
      const error = yield* Effect.flip(TokenBudget.withBudget(chat.generateText({ prompt: "two" }), budget))

      assert.isTrue(TokenBudget.isExceeded(error))
      assert.strictEqual(calls.count, 1)
    }).pipe(TestUtils.withLanguageModel(options))
  })

  it.effect("charges calls made by tool handlers", () => {
    const Delegate = Tool.make("Delegate", {})
    const toolkit = Toolkit.make(Delegate)
    let calls = 0
    return Effect.gen(function*() {
      const budget = yield* TokenBudget.make(1000)
      yield* LanguageModel.generateText({ prompt: "delegate", toolkit }).pipe(TokenBudget.withBudget(budget))

      assert.strictEqual(yield* budget.used, 200)
    }).pipe(
      Effect.provide(toolkit.toLayer({ Delegate: () => Effect.asVoid(Effect.orDie(generate)) })),
      TestUtils.withLanguageModel({
        generateText: () =>
          calls++ === 0
            ? [{ type: "tool-call", id: "1", name: "Delegate", params: {} }, finish(60, 40)]
            : [finish(60, 40)]
      })
    )
  })

  it.effect("charges every enclosing budget", () => {
    const { calls, options } = provider()
    return Effect.gen(function*() {
      const outer = yield* TokenBudget.make(300)
      const inner = yield* TokenBudget.make(100)
      yield* Effect.gen(function*() {
        yield* TokenBudget.withBudget(generate, inner)
        yield* Effect.flip(TokenBudget.withBudget(generate, inner))
        yield* generate
        yield* generate
        // The outer budget is spent, so a fresh inner budget does not help
        const fresh = yield* TokenBudget.make(100)
        yield* Effect.flip(TokenBudget.withBudget(generate, fresh))
      }).pipe(TokenBudget.withBudget(outer))

      assert.strictEqual(calls.count, 3)
      assert.strictEqual(yield* outer.used, 300)
      assert.strictEqual(yield* inner.used, 100)
    }).pipe(TestUtils.withLanguageModel(options))
  })

  it.effect("charges once when the same budget is provided twice", () => {
    const { options } = provider()
    return Effect.gen(function*() {
      const budget = yield* TokenBudget.make(1000)
      yield* generate.pipe(TokenBudget.withBudget(budget), TokenBudget.withBudget(budget))

      assert.strictEqual(yield* budget.used, 100)
    }).pipe(TestUtils.withLanguageModel(options))
  })

  it.effect("overshoots by the calls already running", () =>
    Effect.gen(function*() {
      const latch = yield* Latch.make()
      const budget = yield* TokenBudget.make(100)
      const fiber = yield* Effect.all([generate, generate, generate], { concurrency: "unbounded" }).pipe(
        TokenBudget.withBudget(budget),
        TestUtils.withLanguageModel({ generateText: () => Effect.as(latch.await, [finish(60, 40)]) }),
        Effect.forkChild({ startImmediately: true })
      )
      yield* latch.open
      yield* Fiber.join(fiber)

      assert.strictEqual(yield* budget.used, 300)
    }))

  it.effect("adds up the usage details when totals are missing", () =>
    Effect.gen(function*() {
      const budget = yield* TokenBudget.make(1000)
      yield* TokenBudget.withBudget(generate, budget)

      assert.strictEqual(yield* budget.used, 15)
    }).pipe(TestUtils.withLanguageModel({
      generateText: [{
        type: "finish",
        reason: "stop",
        usage: {
          inputTokens: { total: undefined, uncached: 1, cacheRead: 2, cacheWrite: 3 },
          outputTokens: { total: undefined, text: 4, reasoning: 5 }
        }
      }]
    })))

  it("does not treat a provider quota error as an exceeded budget", () => {
    const error = AiError.make({
      module: "LanguageModel",
      method: "generateText",
      reason: new AiError.QuotaExhaustedError({})
    })

    assert.isFalse(TokenBudget.isExceeded(error))
  })
})
