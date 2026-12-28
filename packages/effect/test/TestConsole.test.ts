import { assert, describe, it } from "@effect/vitest"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as TestConsole from "effect/testing/TestConsole"

describe("TestConsole", () => {
  it.live("rejects a live console", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(
        TestConsole.testConsoleWith(() => Effect.void).pipe(
          Effect.provideService(Console.Console, Console.Console.defaultValue())
        )
      )
      assert.deepStrictEqual(
        exit,
        Exit.die(new Error("TestConsole: the current Console is not a TestConsole, as when running live"))
      )
    }))

  for (
    const [method, write, read] of [
      ["warn", Console.warn, TestConsole.warnLines],
      ["info", Console.info, TestConsole.infoLines],
      ["debug", Console.debug, TestConsole.debugLines],
      ["trace", Console.trace, TestConsole.traceLines]
    ] as const
  ) {
    it.effect(`${method}Lines captures parameters from only ${method} calls`, () =>
      Effect.gen(function*() {
        const details = { value: 1 }
        yield* Console.log("log", details)
        yield* Console.error("error", details)
        yield* Console.warn("warn", details)
        yield* Console.info("info", details)
        yield* Console.debug("debug", details)
        yield* Console.trace("trace", details)
        yield* write("second", 42)

        const lines = yield* read
        assert.deepStrictEqual(lines, [method, details, "second", 42])
      }))
  }
})
