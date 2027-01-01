import { Config, Context, Effect, Path, type Schema } from "effect"
import { Argument, Flag, Prompt } from "effect/cli"
import { describe, expect, it } from "tstyche"

describe("Param", () => {
  class Settings extends Context.Service<Settings, string>()("Settings") {}
  class Fallback extends Context.Service<Fallback, number>()("Fallback") {}

  it("combines parser and fallback config services", () => {
    const config = Config.Int("count").pipe(Config.mapEffect(() => Fallback))
    const flag = Flag.String("name").pipe(Flag.withDefault(Settings), Flag.withFallbackConfig(config))
    expect(flag).type.toBe<Flag.Flag<string | number, Settings | Fallback>>()
    expect(Argument.withFallbackConfig(Argument.Int("count"), config)).type.toBe<Argument.Argument<number, Fallback>>()
  })

  it("keeps the CLI environment implicit", () => {
    const flag = Flag.String("path").pipe(Flag.withDefault(Effect.map(Path.Path, (path) => path.sep)))
    expect(flag).type.toBe<Flag.Flag<string>>()
    expect(Flag.withDefault<number, 1>(Flag.Int("count"), 1)).type.toBe<Flag.Flag<number>>()
  })

  it("combines parser requirements across alternatives, prompts and schemas", () => {
    const prompt = Effect.map(Settings, (message) => Prompt.String({ message }))
    const flag = Flag.String("name").pipe(
      Flag.withFallbackPrompt(prompt),
      Flag.orElse(() => Flag.Int("count").pipe(Flag.withDefault(Fallback))),
      Flag.withDescription("Name or count")
    )
    expect(flag).type.toBe<Flag.Flag<string | number, Settings | Fallback>>()
    const schema = {} as Schema.ConstraintCodec<number, string, Settings, never>
    expect(Flag.String("value").pipe(Flag.withSchema(schema))).type.toBe<Flag.Flag<number, Settings>>()
    expect(Argument.FileSchema("value", schema)).type.toBe<Argument.Argument<number, Settings>>()
    expect(Flag.FileSchema("value", schema)).type.toBe<Flag.Flag<number, Settings>>()
  })

  it("accepts effectful fallback prompts for flags and arguments", () => {
    const prompt = Effect.succeed(Prompt.String({ message: "Name" }))
    const integerPrompt = Effect.succeed(Prompt.Int({ message: "Count" }))

    const flag = Flag.String("name").pipe(Flag.withFallbackPrompt(prompt))
    const argument = Argument.String("name").pipe(Argument.withFallbackPrompt(prompt))
    const integerFlag = Flag.String("count").pipe(Flag.withFallbackPrompt(integerPrompt))
    const integerArgument = Argument.String("count").pipe(Argument.withFallbackPrompt(integerPrompt))

    expect(flag).type.toBe<Flag.Flag<string>>()
    expect(argument).type.toBe<Argument.Argument<string>>()
    expect(integerFlag).type.toBe<Flag.Flag<string | number>>()
    expect(integerArgument).type.toBe<Argument.Argument<string | number>>()
  })
})
