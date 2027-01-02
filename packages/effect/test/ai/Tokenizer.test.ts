import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Prompt, Tokenizer } from "effect/ai"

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

      assert.deepStrictEqual(output.content, [input.content[1]])
      assert.isAtMost((yield* tokenizer.tokenize(output)).length, 2)
    }))

  it.effect("truncate keeps system messages and never starts with a tool result", () =>
    Effect.gen(function*() {
      const tokenizer = Tokenizer.make({
        tokenize: (prompt) => Effect.succeed(prompt.content.map((_, index) => index))
      })
      const input = Prompt.make([
        { role: "system", content: "rules" },
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "Lookup", params: {} }] },
        { role: "tool", content: [{ type: "tool-result", id: "c1", name: "Lookup", isFailure: false, result: 1 }] },
        { role: "user", content: "thanks" }
      ])
      const roles = (maxTokens: number) =>
        Effect.map(tokenizer.truncate(input, maxTokens), (output) => output.content.map((message) => message.role))

      assert.deepStrictEqual(yield* roles(3), ["system", "user"])
      assert.deepStrictEqual(yield* roles(4), ["system", "assistant", "tool", "user"])
    }))
})
