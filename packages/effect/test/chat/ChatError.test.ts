import { describe, it } from "@effect/vitest"
import { Duration, Effect, Schema } from "effect"
import { ChatError } from "effect/chat"
import { Assert } from "effect/testing"

const cause = new Error("https://example.com/files/secret.txt")

const reasons: ReadonlyArray<ChatError.ChatErrorReason> = [
  new ChatError.RateLimited({ retryAfter: Duration.seconds(3), detail: "ratelimited", cause }),
  new ChatError.Unsupported({ capability: "edit", detail: "no_edit", cause }),
  new ChatError.Transport({ retry: "uncertain", detail: "timeout", cause }),
  new ChatError.PlatformUnavailable({ retry: "retry", detail: "503", cause }),
  new ChatError.NoAdapter({ detail: "none", cause }),
  new ChatError.Unauthenticated({ detail: "invalid_auth", cause }),
  new ChatError.Forbidden({ detail: "not_in_channel", cause }),
  new ChatError.NotFound({ detail: "channel_not_found", cause }),
  new ChatError.TooLarge({ detail: "msg_too_long", cause }),
  new ChatError.InvalidRequest({ detail: "invalid_blocks", cause }),
  new ChatError.InvalidResponse({ detail: "bad_json", cause }),
  new ChatError.Unknown({ detail: "unknown", cause })
]

describe("ChatError", () => {
  it("fixes the retry value per reason", () => {
    Assert.equals(
      reasons.map((reason) => reason.retry),
      [
        "retry",
        "denied",
        "uncertain",
        "retry",
        "denied",
        "denied",
        "denied",
        "denied",
        "denied",
        "denied",
        "denied",
        "uncertain"
      ]
    )
  })

  it.effect("round-trips every reason through its Schema, cause included", () =>
    Effect.gen(function*() {
      const codec = Schema.toCodecJson(ChatError.ChatError)
      for (const reason of reasons) {
        const error = new ChatError.ChatError({ platform: "slack", op: "post", reason })
        const decoded = yield* Schema.decodeEffect(codec)(yield* Schema.encodeEffect(codec)(error))
        Assert.strictEquals(decoded.reason._tag, reason._tag)
        Assert.strictEquals(decoded.reason.detail, reason.detail)
        Assert.strictEquals(decoded.retry, error.retry)
        Assert.instanceOf(decoded.reason.cause, Error)
        Assert.strictEquals((decoded.reason.cause as Error).message, cause.message)
      }
    }))

  it("leaves cause out of toJSON and message", () => {
    for (const reason of reasons) {
      const error = new ChatError.ChatError({ platform: "slack", op: "post", reason })
      Assert.notIncludes(JSON.stringify(error), "secret")
      Assert.notIncludes(JSON.stringify(reason), "secret")
      Assert.notIncludes(error.message, "secret")
    }
  })

  it("delegates retryAfter to the reason", () => {
    const error = new ChatError.ChatError({ platform: "slack", op: "post", reason: reasons[0] })
    Assert.equals(error.retryAfter, Duration.seconds(3))
  })
})
