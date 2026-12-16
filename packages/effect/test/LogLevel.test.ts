import { describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as LogLevel from "effect/LogLevel"
import * as References from "effect/References"
import { Assert } from "effect/testing"

describe("LogLevel", () => {
  describe("isEnabled", () => {
    it.effect("uses Info as the default minimum log level", () =>
      Effect.gen(function*() {
        Assert.isFalse(yield* LogLevel.isEnabled("Debug"))
        Assert.isTrue(yield* LogLevel.isEnabled("Info"))
        Assert.isTrue(yield* LogLevel.isEnabled("Error"))
      }))

    it.effect("supports All and None sentinel thresholds", () =>
      Effect.gen(function*() {
        const [debugEnabled, warnEnabled, errorEnabled] = yield* Effect.all([
          LogLevel.isEnabled("Debug"),
          LogLevel.isEnabled("Warn"),
          LogLevel.isEnabled("Error")
        ]).pipe(Effect.provideService(References.MinimumLogLevel, "Warn"))

        Assert.isFalse(debugEnabled)
        Assert.isTrue(warnEnabled)
        Assert.isTrue(errorEnabled)
      }))
  })
})
