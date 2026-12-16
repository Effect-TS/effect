import * as CloudflareClient from "@effect/ai-cloudflare/CloudflareClient"
import * as CloudflareDecisionModel from "@effect/ai-cloudflare/CloudflareDecisionModel"
import { describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted, Schema } from "effect"
import { Decision, DecisionModel, Model } from "effect/ai"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { Assert } from "effect/testing"

const Triage = Decision.make({
  input: Schema.Struct({ message: Schema.String }),
  decisions: {
    team: Decision.classify({
      instructions: "Which team should handle this request?",
      criteria: { billing: "Payments", technical: "Outages" }
    }),
    severity: Decision.rate({
      instructions: "How severe is the impact?",
      criteria: ["Minor", "Major", "Critical"]
    }),
    urgent: Decision.probability({
      instructions: "Does this need immediate attention?",
      criteria: { false: "Can wait", true: "Act now" }
    })
  }
})

const input = { message: "Checkout is down" }

const answers = {
  team: {
    type: "choice",
    choice: "technical",
    confidence: 0.9,
    probabilities: { billing: 0.1, technical: 0.9 }
  },
  severity: {
    type: "score",
    score: 1.75,
    confidence: 0.8,
    probabilities: { "0": 0.05, "1": 0.15, "2": 0.8 },
    legend: { "0": "Minor", "1": "Major", "2": "Critical" }
  },
  urgent: { type: "noul", noul: 0.99 }
}

const clientLayer = (
  answers: unknown,
  onRequest: (request: HttpClientRequest.HttpClientRequest) => void = () => {},
  model = "clef"
) =>
  CloudflareClient.layer({ accountId: "test-account", apiKey: Redacted.make("test-token") }).pipe(
    Layer.provide(Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.makeWith(
        Effect.map((request) => {
          onRequest(request)
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              success: true,
              result: { model, answers, usage: { input_tokens: 120, output_tokens: 0 } }
            })
          )
        }),
        Effect.succeed as HttpClient.HttpClient.Preprocess<HttpClientError.HttpClientError, never>
      )
    ))
  )

const layer = (answers: unknown) =>
  CloudflareDecisionModel.layer({ model: "clef" }).pipe(Layer.provide(clientLayer(answers)))

const Structured = Decision.make({
  input: Schema.String,
  decisions: {
    severity: Decision.rate({
      instructions: ["How severe?"],
      criteria: ["Minor", { label: "Critical", description: { impact: "outage" } }]
    })
  }
})

describe("CloudflareDecisionModel", () => {
  it.effect("sends every decision as a question and maps the answers", () =>
    Effect.gen(function*() {
      const result = yield* DecisionModel.decide(Triage, { input })
      Assert.strictEquals(yield* Model.ProviderName, "cloudflare")
      Assert.strictEquals(yield* Model.ModelName, "clef")
      Assert.strictEquals(result.answers.team.label, "technical")
      Assert.equals({ ...result.answers.team.probabilities }, { billing: 0.1, technical: 0.9 })
      Assert.strictEquals(result.answers.team.confidence, 0.9)
      Assert.strictEquals(result.answers.severity.label, "Critical")
      Assert.strictEquals(result.answers.severity.rating, 1.75)
      Assert.equals({ ...result.answers.severity.probabilities }, { Minor: 0.05, Major: 0.15, Critical: 0.8 })
      Assert.strictEquals(result.answers.urgent.probability, 0.99)
      Assert.strictEquals(result.usage.inputTokens, 120)
      Assert.strictEquals(result.usage.outputTokens, 0)
    }).pipe(
      Effect.provide(CloudflareDecisionModel.model("clef")),
      Effect.provide(clientLayer(answers, (request) => {
        Assert.strictEquals(request.body._tag, "Uint8Array")
        if (request.body._tag === "Uint8Array") {
          Assert.equals(JSON.parse(new TextDecoder().decode(request.body.body)), {
            model: "clef",
            state: input,
            questions: {
              team: {
                type: "choice",
                instructions: Triage.decisions.team.instructions,
                criteria: Triage.decisions.team.criteria
              },
              severity: {
                type: "score",
                instructions: Triage.decisions.severity.instructions,
                criteria: ["Minor", "Major", "Critical"]
              },
              urgent: {
                type: "noul",
                instructions: Triage.decisions.urgent.instructions,
                criteria: Triage.decisions.urgent.criteria
              }
            }
          })
        }
      }))
    ))

  it.effect("sends an arbitrary model identifier through the decision request", () => {
    const model = "clef-next"
    return Effect.gen(function*() {
      const result = yield* DecisionModel.decide(Triage, { input })
      Assert.strictEquals(yield* Model.ModelName, model)
      Assert.strictEquals(result.answers.urgent.probability, 0.99)
    }).pipe(
      Effect.provide(CloudflareDecisionModel.model(model)),
      Effect.provide(clientLayer(answers, (request) => {
        Assert.strictEquals(
          request.url,
          `https://api.cloudflare.com/client/v4/accounts/test-account/ai/run/@cf/cloudflare/${model}`
        )
        Assert.strictEquals(request.body._tag, "Uint8Array")
        if (request.body._tag === "Uint8Array") {
          Assert.strictEquals(JSON.parse(new TextDecoder().decode(request.body.body)).model, model)
        }
      }, model))
    )
  })

  it.effect("accepts probabilities with four-decimal rounding drift", () =>
    Effect.gen(function*() {
      const result = yield* DecisionModel.decide(Triage, { input })
      Assert.strictEquals(result.answers.severity.label, "Minor")
      Assert.closeTo(result.answers.severity.probabilities.Minor, 1 / 3, 1e-10)
    }).pipe(Effect.provide(layer({
      ...answers,
      severity: {
        ...answers.severity,
        score: 1,
        confidence: 0.3333,
        probabilities: { "0": 0.3333, "1": 0.3333, "2": 0.3333 }
      }
    }))))

  for (
    const [name, invalid] of [
      ["a missing answer", { team: answers.team, severity: answers.severity }],
      ["a skipped rating level", {
        ...answers,
        severity: { ...answers.severity, probabilities: { "0": 0.2, "2": 0.8 } }
      }],
      ["drift beyond four decimals", {
        ...answers,
        team: { ...answers.team, probabilities: { billing: 0.1, technical: 0.89 } }
      }]
    ] as const
  ) {
    it.effect(`fails with InvalidOutputError for ${name}`, () =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(DecisionModel.decide(Triage, { input }))
        Assert.strictEquals(error.reason._tag, "InvalidOutputError")
      }).pipe(Effect.provide(layer(invalid))))
  }

  it.effect("sends byte arrays, base64 strings, and data URLs as images listed by reference in the state", () => {
    const dataUrl = "data:image/webp;base64,UklGRg=="
    const Screenshots = Decision.make({
      input: Schema.Struct({ message: Schema.String, shots: Schema.Array(Decision.Image) }),
      decisions: Triage.decisions
    })
    const shots = [
      { mediaType: "image/png", data: new Uint8Array([137, 80, 78, 71]) },
      { mediaType: "image/jpeg", data: "/9j/4AAQ" },
      { mediaType: "image/webp", data: new URL(dataUrl) }
    ]
    return Effect.gen(function*() {
      const result = yield* DecisionModel.decide(Screenshots, { input: { ...input, shots } })
      Assert.strictEquals(result.answers.urgent.probability, 0.99)
    }).pipe(
      Effect.provide(CloudflareDecisionModel.layer({ model: "clef" })),
      Effect.provide(clientLayer(answers, (request) => {
        Assert.strictEquals(request.body._tag, "Uint8Array")
        if (request.body._tag === "Uint8Array") {
          const body = JSON.parse(new TextDecoder().decode(request.body.body))
          const [png, jpeg, webp] = JSON.parse(body.state.slice(body.state.indexOf("{"))).shots
          Assert.strictEquals(
            body.state,
            `Image 1: ${png}\nImage 2: ${jpeg}\nImage 3: ${webp}\n\n` +
              JSON.stringify({ ...input, shots: [png, jpeg, webp] })
          )
          Assert.equals(body.images, [
            { content_type: "image/png", base64: "iVBORw==" },
            { content_type: "image/jpeg", base64: "/9j/4AAQ" },
            dataUrl
          ])
        }
      }))
    )
  })

  it.effect("rejects remote image URLs without sending a request", () => {
    let requests = 0
    const Photo = Decision.make({ input: Schema.Struct({ photo: Decision.Image }), decisions: Triage.decisions })
    return Effect.gen(function*() {
      const error = yield* Effect.flip(DecisionModel.decide(Photo, {
        input: { photo: { mediaType: "image/png", data: new URL("https://example.com/cat.png") } }
      }))
      Assert.strictEquals(error.reason._tag, "InvalidUserInputError")
      Assert.strictEquals(requests, 0)
    }).pipe(
      Effect.provide(CloudflareDecisionModel.layer({ model: "clef" })),
      Effect.provide(clientLayer(answers, () => {
        requests++
      }))
    )
  })

  it.effect("sends structured descriptions and maps score indices to labels", () =>
    Effect.gen(function*() {
      const result = yield* DecisionModel.decide(Structured, { input: "Checkout is down" })
      Assert.strictEquals(result.answers.severity.label, "Critical")
      Assert.equals({ ...result.answers.severity.probabilities }, { Minor: 0.1, Critical: 0.9 })
    }).pipe(
      Effect.provide(CloudflareDecisionModel.layer({ model: "clef" })),
      Effect.provide(clientLayer({
        severity: {
          type: "score",
          score: 0.9,
          probabilities: { "0": 0.1, "1": 0.9 },
          confidence: 0.9,
          legend: { "0": "Minor", "1": { impact: "outage" } }
        }
      }, (request) => {
        Assert.strictEquals(request.body._tag, "Uint8Array")
        if (request.body._tag === "Uint8Array") {
          Assert.equals(JSON.parse(new TextDecoder().decode(request.body.body)).questions, {
            severity: { type: "score", instructions: ["How severe?"], criteria: ["Minor", { impact: "outage" }] }
          })
        }
      }))
    ))
})
