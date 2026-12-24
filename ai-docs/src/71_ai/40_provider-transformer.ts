/**
 * @title Applying policies to every provider request
 *
 * Use `LanguageModel.layerProviderTransformer` to wrap the requests language
 * models send to their providers. This example gives each agent run a token
 * budget. The same hook can track costs, limit request rates, or cache responses.
 */
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai"
import { Config, Context, Effect, Layer, Ref, Schema, Stream } from "effect"
import { AiError, Chat, LanguageModel, type Response, Tool, Toolkit } from "effect/ai"
import { FetchHttpClient } from "effect/http"

const OpenAiClientLayer = OpenAiClient.layerConfig({
  apiKey: Config.Redacted("OPENAI_API_KEY")
}).pipe(Layer.provide(FetchHttpClient.layer))

// Create a layer that stops sending requests once `limit` tokens are used.
//
// This is a soft limit. Usage is only known after a response finishes, so
// concurrent requests can exceed it, and usage the provider does not report is
// not counted.
const layerTokenBudget = (limit: number) =>
  Layer.unwrap(Effect.gen(function*() {
    const used = yield* Ref.make(0)

    // Fail before the request reaches the provider
    const admit = Effect.gen(function*() {
      if ((yield* Ref.get(used)) < limit) return
      return yield* AiError.make({
        module: "TokenBudget",
        method: "admit",
        reason: new AiError.RequestRejectedError({
          description: `Token budget of ${limit} exhausted`
        })
      })
    })

    // Providers report usage in the `finish` part of a response
    const charge = (part: Response.PartEncoded | Response.StreamPartEncoded) =>
      part.type === "finish"
        ? Ref.update(used, (n) => n + (part.usage.inputTokens.total ?? 0) + (part.usage.outputTokens.total ?? 0))
        : Effect.void

    return LanguageModel.layerProviderTransformer({
      // Used by both `generateText` and `generateObject`
      generateText: (request) =>
        admit.pipe(
          Effect.andThen(request),
          Effect.tap((parts) => Effect.forEach(parts, charge, { discard: true }))
        ),
      // Charge whole chunks instead of using `Stream.tap`, which would split them.
      // Tool calls are skipped when their chunk ends with a truncated finish, and
      // that only works while the chunk stays in one piece.
      streamText: (request) =>
        admit.pipe(
          Effect.as(Stream.mapArrayEffect(
            request,
            (parts) => Effect.as(Effect.forEach(parts, charge, { discard: true }), parts)
          )),
          Stream.unwrap
        )
    })
  }))

const Tools = Toolkit.make(Tool.make("summarizeSource", {
  description: "Summarize a source document",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.String,
  failure: AiError.AiError,
  dependencies: [LanguageModel.LanguageModel]
}))

const ToolsLayer = Tools.toLayer({
  // Model calls made by tool handlers use the budget of the agent run
  summarizeSource: Effect.fn("Tools.summarizeSource")(function*({ text }) {
    const response = yield* LanguageModel.generateText({
      prompt: `Summarize this source in three sentences:\n${text}`
    })
    return response.text
  })
})

export class ResearchError extends Schema.TaggedError<ResearchError>()("ResearchError", {
  reason: AiError.AiErrorReason
}) {}

export class Researcher extends Context.Service<Researcher, {
  research(question: string): Effect.Effect<string, ResearchError>
}>()("acme/Researcher") {
  static readonly layer = Layer.effect(
    Researcher,
    Effect.gen(function*() {
      const modelLayer = yield* OpenAiLanguageModel.model("gpt-5.2").captureRequirements
      const tools = yield* Tools

      const research = Effect.fn("Researcher.research")(
        function*(question: string) {
          const session = yield* Chat.fromPrompt(question)
          while (true) {
            const response = yield* session.generateText({ prompt: [], toolkit: tools })
            if (response.toolCalls.length === 0) return response.text
          }
        },
        // Handle an exhausted budget separately from provider failures
        Effect.catchReason(
          "AiError",
          "RequestRejectedError",
          (reason) => Effect.succeed(`Research stopped early: ${reason.description}`)
        ),
        Effect.catchTag("AiError", (error) => Effect.fail(new ResearchError({ reason: error.reason }))),
        Effect.provide(modelLayer),
        // Create the layer for each call, so that every run gets its own budget
        (effect) => Effect.provide(effect, layerTokenBudget(50_000))
      )

      return Researcher.of({ research })
    })
  ).pipe(
    Layer.provide([OpenAiClientLayer, ToolsLayer])
  )
}
