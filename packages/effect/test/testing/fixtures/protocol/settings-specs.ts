import { Config, Duration, Schema } from "effect"
import { Test, TestAnnotation, TestSettings } from "effect/testing"

export const observedSettings = TestAnnotation.make("test/protocol/ObservedSettings", {
  schema: Schema.Struct({
    timeoutMillis: Schema.Number,
    retries: Schema.Number,
    repeats: Schema.Number,
    runs: Schema.Number,
    shrinks: Schema.Number,
    size: Schema.Number,
    seed: Schema.UndefinedOr(Schema.Number),
    envValue: Schema.String
  }),
  initial: {
    timeoutMillis: 0,
    retries: 0,
    repeats: 0,
    runs: 0,
    shrinks: 0,
    size: 0,
    seed: undefined,
    envValue: ""
  },
  combine: (_a, b) => b
})

export default Test.root("settings")(function*() {
  yield* Test.test("reads run settings")(function*() {
    const settings = yield* TestSettings.CurrentSettings
    const envValue = yield* Config.String("PROTOCOL_ENV").pipe(Config.withDefault("missing"))
    yield* TestAnnotation.record(observedSettings, {
      timeoutMillis: Duration.toMillis(settings.timeout),
      retries: settings.retries,
      repeats: settings.repeats,
      runs: settings.runs,
      shrinks: settings.shrinks,
      size: settings.size,
      seed: settings.seed,
      envValue
    })
  })
})
