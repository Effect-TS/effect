import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Terminal } from "effect"
import { TestTerminal } from "effect/testing"

describe("TestTerminal", () => {
  it.effect("readLine returns scripted lines, then the partial line, then quits", () =>
    Effect.gen(function*() {
      const terminal = yield* Terminal.Terminal
      yield* TestTerminal.inputText("first\nsecond")

      assert.strictEqual(yield* terminal.readLine, "first")
      assert.strictEqual(yield* terminal.readLine, "second")
      assert.isTrue(Terminal.isQuitError(yield* Effect.flip(terminal.readLine)))
    }).pipe(Effect.provide(TestTerminal.layer())))

  it.effect("open input waits for more input until endInput", () =>
    Effect.gen(function*() {
      const terminal = yield* Terminal.Terminal
      const fiber = yield* Effect.forkChild(terminal.readLine)
      yield* Effect.yieldNow
      yield* TestTerminal.inputText("partial")
      yield* TestTerminal.endInput

      assert.strictEqual(yield* Fiber.join(fiber), "partial")
    }).pipe(Effect.provide(TestTerminal.layer({ open: true }))))
})
