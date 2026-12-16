import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Prompt, Tokenizer } from "effect/ai"
import { Assert } from "effect/testing"

describe("Tokenizer", () => {
  it.effect("truncate accounts for costs between messages", () =>
    Effect.gen(function*() {
      const tokenizer = Tokenizer.make({
        tokenize: (prompt) =>
          Effect.succeed(
            Array.from({ length: Math.max(0, prompt.content.length * 2 - 1) }, (_, index) => index)
          )
      })
      const input = Prompt.make([
        { role: "user", content: "a" },
        { role: "assistant", content: "b" }
      ])

      const output = yield* tokenizer.truncate(input, 2)

      Assert.equals(output.content, [input.content[1]])
      Assert.lessThanOrEqualTo((yield* tokenizer.tokenize(output)).length, 2)
    }))
})
