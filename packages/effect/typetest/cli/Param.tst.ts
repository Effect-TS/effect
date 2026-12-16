import { Context, Effect, Path, type Schema } from "effect"
import { Argument, Command, Flag, Param, Prompt } from "effect/cli"
import { describe, expect, it } from "tstyche"

describe("Param", () => {
  class Settings extends Context.Service<Settings, string>()("Settings") {}
  class Fallback extends Context.Service<Fallback, number>()("Fallback") {}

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

  it("tracks services for building and running fallback prompts in the parser", () => {
    const prompt = Prompt.String({ message: "Name", validate: (value) => Effect.as(Fallback, value) })
    const built = Effect.as(Settings, prompt)
    const name = Flag.String("name").pipe(Flag.withFallbackPrompt(prompt))
    const file = Argument.withFallbackPrompt(Argument.String("file"), built)
    expect(name).type.toBe<Flag.Flag<string, Fallback>>()
    expect(file).type.toBe<Argument.Argument<string, Settings | Fallback>>()
    expect(Param.withFallbackPrompt(Flag.String("name"), built)).type.toBe<Flag.Flag<string, Settings | Fallback>>()
    const command = Command.make("app", { name, file })
    expect<Command.ParserServices<typeof command>>().type.toBe<Settings | Fallback>()
    expect<Command.HandlerServices<typeof command>>().type.toBe<never>()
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
