import { describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Sink from "effect/Sink"
import * as Stdio from "effect/Stdio"
import * as Stream from "effect/Stream"
import { Assert } from "effect/testing"

describe("Stdio", () => {
  it.effect("make defaults stderr terminal state to false", () =>
    Effect.gen(function*() {
      const stdio = Stdio.make({
        args: Effect.succeed([]),
        stdin: Stream.empty,
        stdout: () => Sink.drain,
        stderr: () => Sink.drain,
        stdoutIsTerminal: Effect.succeed(true)
      })
      Assert.isFalse(yield* stdio.stderrIsTerminal)
    }))

  it.effect("layerTest defaults terminal state to false", () =>
    Effect.gen(function*() {
      const stdio = yield* Stdio.Stdio
      Assert.isFalse(yield* stdio.stdinIsTerminal)
      Assert.isFalse(yield* stdio.stdoutIsTerminal)
      Assert.isFalse(yield* stdio.stderrIsTerminal)
    }).pipe(Effect.provide(Stdio.layerTest({}))))

  it.effect("layerTest allows terminal state overrides", () =>
    Effect.gen(function*() {
      const stdio = yield* Stdio.Stdio
      Assert.isTrue(yield* stdio.stdinIsTerminal)
      Assert.isTrue(yield* stdio.stdoutIsTerminal)
      Assert.isTrue(yield* stdio.stderrIsTerminal)
    }).pipe(Effect.provide(Stdio.layerTest({
      stdinIsTerminal: Effect.succeed(true),
      stdoutIsTerminal: Effect.succeed(true),
      stderrIsTerminal: Effect.succeed(true)
    }))))
})
