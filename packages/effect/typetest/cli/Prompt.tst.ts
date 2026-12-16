import { Context, Effect, Match, Path, type Queue, type Redacted, type Terminal } from "effect"
import { Prompt } from "effect/cli"
import { describe, expect, it } from "tstyche"

declare const stringEvents: Queue.Dequeue<string, never>
declare const objectEvents: Queue.Dequeue<{ readonly tick: number }, never>

describe("Prompt", () => {
  class Users extends Context.Service<Users, string>()("Users") {}
  class Settings extends Context.Service<Settings, number>()("Settings") {}

  it("combines services while preserving outputs and quit errors", () => {
    const name = Prompt.String({ message: "Name", validate: (name) => Effect.as(Users, name) })
    const count = Prompt.Int({ message: "Count", validate: () => Effect.as(Settings, 1) })
    expect(name).type.toBe<Prompt.Prompt<string, Users>>()
    expect(Prompt.File({ filter: () => Effect.as(Path.Path, true) })).type.toBe<Prompt.Prompt<string>>()
    expect(Prompt.File()).type.toBe<Prompt.Prompt<string>>()
    expect(Prompt.File({ filter: () => Effect.as(Users, true) })).type.toBe<Prompt.Prompt<string, Users>>()
    expect(name.pipe(Prompt.map((s) => s.length))).type.toBe<Prompt.Prompt<number, Users>>()
    expect(name.pipe(Prompt.flatMap(() => count))).type.toBe<Prompt.Prompt<number, Users | Settings>>()
    expect(Prompt.all([name, count])).type.toBe<Prompt.Prompt<[string, number], Users | Settings>>()
    expect(Prompt.all({ name, count })).type.toBe<Prompt.Prompt<{ name: string; count: number }, Users | Settings>>()
    expect(Prompt.all(new Set([name]))).type.toBe<Prompt.Prompt<Array<string>, Users>>()
    const yielded = Effect.gen(function*() {
      return yield* name
    })
    expect(yielded).type.toBe<Effect.Effect<string, Terminal.QuitError, Prompt.Environment | Users>>()
    expect(Prompt.run(name)).type.toBe<typeof yielded>()
  })

  it("infers services from initial state and handlers", () => {
    class Process extends Context.Service<Process, void>()("Process") {}
    class Clear extends Context.Service<Clear, void>()("Clear") {}
    const prompt = Prompt.Custom(Effect.map(Settings, (n) => n), {
      render: () => Effect.as(Users, ""),
      process: (_, state) => Effect.as(Process, { _tag: "Submit" as const, value: state }),
      clear: () => Effect.as(Clear, "")
    })
    expect(prompt).type.toBe<Prompt.Prompt<number, Settings | Users | Process | Clear>>()
  })

  it("all checks symbol fields and accepts object type aliases", () => {
    const key = Symbol()
    type Fields = {
      text: Prompt.Prompt<string>
      [key]: Prompt.Prompt<number>
    }
    const fields: Fields = { text: Prompt.String({ message: "Text" }), [key]: Prompt.Int({ message: "Number" }) }
    expect(Prompt.all(fields)).type.toBe<Prompt.Prompt<{ text: string; [key]: number }>>()
    type IndexedFields = {
      [key: string]: Prompt.Prompt<number>
    }
    const indexed: IndexedFields = { value: fields[key] }
    expect(Prompt.all(indexed)).type.toBe<Prompt.Prompt<{ [key: string]: number }>>()
    expect(Prompt.all([fields.text, fields[key]])).type.toBe<Prompt.Prompt<[string, number]>>()
    expect(Prompt.all(new Set([fields[key]]))).type.toBe<Prompt.Prompt<Array<number>>>()
    expect(Prompt.all).type.not.toBeCallableWith({ [key]: 42 })
    expect(Prompt.all).type.not.toBeCallableWith(42)
    expect(Prompt.all).type.not.toBeCallableWith("value")
    expect(Prompt.all).type.not.toBeCallableWith({ text: fields.text, [key]: 42 })
  })

  it("allows select messages to be omitted but requires an autocomplete message", () => {
    const options = { choices: [{ title: "First", value: "first" }] }
    expect(Prompt.Select).type.toBeCallableWith(options)
    expect(Prompt.MultiSelect).type.toBeCallableWith(options)
    expect(Prompt.AutoComplete).type.not.toBeCallableWith(options)
  })

  it("preserves service-free constructor parameters and return types", () => {
    const wrap = (opts: Parameters<typeof Prompt.String>[0]): Prompt.Prompt<string> => Prompt.String(opts)
    expect(wrap({ message: "Name" })).type.toBe<Prompt.Prompt<string>>()

    expect<Parameters<typeof Prompt.String>[0]>().type.toBe<Prompt.TextOptions>()
    expect<ReturnType<typeof Prompt.String>>().type.toBe<Prompt.Prompt<string>>()
    expect<Parameters<typeof Prompt.Hidden>[0]>().type.toBe<Prompt.TextOptions>()
    expect<ReturnType<typeof Prompt.Hidden>>().type.toBe<Prompt.Prompt<Redacted.Redacted>>()
    expect<Parameters<typeof Prompt.Password>[0]>().type.toBe<Prompt.TextOptions>()
    expect<ReturnType<typeof Prompt.Password>>().type.toBe<Prompt.Prompt<Redacted.Redacted>>()
    expect<Parameters<typeof Prompt.File>[0]>().type.toBe<Prompt.FileOptions | undefined>()
    expect<ReturnType<typeof Prompt.File>>().type.toBe<Prompt.Prompt<string>>()
    expect<Parameters<typeof Prompt.List>[0]>().type.toBe<Prompt.ListOptions>()
    expect<ReturnType<typeof Prompt.List>>().type.toBe<Prompt.Prompt<Array<string>>>()
    expect<Parameters<typeof Prompt.Date>[0]>().type.toBe<Prompt.DateOptions>()
    expect<ReturnType<typeof Prompt.Date>>().type.toBe<Prompt.Prompt<Date>>()
  })

  it("numeric option types match their constructors", () => {
    const intOptions: Prompt.IntOptions = { message: "Count", min: 0, incrementBy: 2 }
    const numberOptions: Prompt.NumberOptions = { ...intOptions, precision: 3 }
    expect(Prompt.Int).type.toBeCallableWith(intOptions)
    expect(Prompt.Number).type.toBeCallableWith(numberOptions)
    expect<Parameters<typeof Prompt.Int>[0]>().type.toBe<Prompt.IntOptions>()
    expect<Parameters<typeof Prompt.Number>[0]>().type.toBe<Prompt.NumberOptions>()
    expect<Prompt.NumberOptions>().type.toBeAssignableTo<Prompt.IntOptions>()
  })

  it("TextOptions remains shared by text controls", () => {
    const options: Prompt.TextOptions = { message: "Value" }
    expect(Prompt.String).type.toBeCallableWith(options)
    expect(Prompt.Hidden).type.toBeCallableWith(options)
    expect(Prompt.Password).type.toBeCallableWith(options)
    expect<Prompt.ListOptions>().type.toBeAssignableTo<Prompt.TextOptions>()
  })

  describe("Theme", () => {
    it("supports context and per-prompt customization", () => {
      expect(Prompt.makeTheme({ prefix: "!", primaryColor: "primary" })).type.toBe<Prompt.Theme>()
      expect(Prompt.String).type.toBeCallableWith({
        message: "Name",
        theme: { prefix: "!", errorColor: "error" }
      })
    })

    it("does not expose the replaced prefix option", () => {
      expect(Prompt.String).type.not.toBeCallableWith({ message: "Name", prefix: "!" })
    })
  })

  describe("custom", () => {
    it("without events, process receives Terminal.UserInput", () => {
      Prompt.Custom(
        { count: 0 },
        {
          render: () => Effect.succeed(""),
          process: (input, _state) => {
            expect(input).type.toBe<Terminal.UserInput>()
            return Effect.succeed({ _tag: "Submit" as const, value: 42 })
          },
          clear: () => Effect.succeed("")
        }
      )
    })

    it("with events, process receives ProcessInput<A>", () => {
      Prompt.Custom(
        { count: 0 },
        stringEvents,
        {
          render: () => Effect.succeed(""),
          process: (input, _state) => {
            expect(input).type.toBe<Prompt.ProcessInput<string>>()
            return Effect.succeed({ _tag: "Submit" as const, value: 42 })
          },
          clear: () => Effect.succeed("")
        }
      )
    })

    it("ProcessInput is a discriminated union narrowed by _tag", () => {
      Prompt.Custom(
        { count: 0 },
        objectEvents,
        {
          render: () => Effect.succeed(""),
          process: (input, _state) => {
            if (input._tag === "Input") {
              expect(input.input).type.toBe<Terminal.UserInput>()
            } else {
              expect(input.value).type.toBe<{ readonly tick: number }>()
            }
            return Effect.succeed({ _tag: "Submit" as const, value: 0 })
          },
          clear: () => Effect.succeed("")
        }
      )
    })

    it("returns Prompt<Output>", () => {
      const prompt = Prompt.Custom(
        0,
        {
          render: () => Effect.succeed(""),
          process: ({ key }, state) =>
            Effect.succeed(
              key.name === "enter" ? { _tag: "Submit" as const, value: state } : { _tag: "Beep" as const }
            ),
          clear: () => Effect.succeed("")
        }
      )

      expect(prompt).type.toBe<Prompt.Prompt<number>>()
    })

    it("returns Prompt<Output> with events", () => {
      const prompt = Prompt.Custom(
        0,
        stringEvents,
        {
          render: () => Effect.succeed(""),
          process: (input, state) =>
            Effect.succeed(
              Match.value(input).pipe(
                Match.tag("Input", ({ input }) =>
                  input.key.name === "enter" ? { _tag: "Submit" as const, value: state } : { _tag: "Beep" as const }),
                Match.tag("Event", ({ value }) =>
                  value === "tick" ? { _tag: "NextFrame" as const, state: state + 1 } : { _tag: "Beep" as const }),
                Match.exhaustive
              )
            ),
          clear: () => Effect.succeed("")
        }
      )

      expect(prompt).type.toBe<Prompt.Prompt<number>>()
    })
  })
})
