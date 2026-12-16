import { describe, it } from "@effect/vitest"
import { Config, ConfigProvider, Effect, FileSystem, Layer, Option, Path, Ref, Result, Schema, Stdio } from "effect"
import { Argument, CliError, Command, Flag, Param, Primitive, Prompt, TerminalCapabilities } from "effect/cli"
import * as Lexer from "effect/cli/internal/lexer"
import * as Parser from "effect/cli/internal/parser"
import { ChildProcessSpawner } from "effect/process"
import { Assert, TestConsole, TestTerminal } from "effect/testing"

const ConsoleLayer = TestConsole.layer
const FileSystemLayer = FileSystem.layerNoop({})
const PathLayer = Path.layer
const TerminalLayer = TestTerminal.layer()
const StdioLayer = Stdio.layerTest({})
const TerminalCapabilitiesLayer = Layer.succeed(TerminalCapabilities.TerminalCapabilities, {
  canColor: false,
  canAnimate: false,
  canPrompt: true
})
const ChildProcessSpawnerLayer = Layer.succeed(
  ChildProcessSpawner.ChildProcessSpawner,
  ChildProcessSpawner.make(() => Effect.die("Not implemented"))
)

const TestLayer = Layer.mergeAll(
  ConsoleLayer,
  FileSystemLayer,
  PathLayer,
  TerminalLayer,
  StdioLayer,
  TerminalCapabilitiesLayer,
  ChildProcessSpawnerLayer
)

describe("Param", () => {
  it.effect("Never remains an always-failing flag sentinel", () =>
    Effect.gen(function*() {
      for (const sentinel of [Flag.Never, Param.Never(Param.flagKind)]) {
        const missing = yield* Effect.flip(sentinel.parse({ flags: {}, arguments: [] }))
        Assert.instanceOf(missing, CliError.MissingOption)
        const supplied = yield* Effect.flip(sentinel.parse({ flags: { __never__: ["value"] }, arguments: [] }))
        Assert.instanceOf(supplied, CliError.InvalidValue)
      }
    }).pipe(Effect.provide(TestLayer)))

  it.effect("Never remains an always-failing argument sentinel", () =>
    Effect.gen(function*() {
      for (const sentinel of [Argument.Never, Param.Never(Param.argumentKind)]) {
        const missing = yield* Effect.flip(sentinel.parse({ flags: {}, arguments: [] }))
        Assert.instanceOf(missing, CliError.MissingArgument)
        const supplied = yield* Effect.flip(sentinel.parse({ flags: {}, arguments: ["value"] }))
        Assert.instanceOf(supplied, CliError.InvalidValue)
      }
    }).pipe(Effect.provide(TestLayer)))

  describe("boolean", () => {
    it.effect("returns MissingOption when a boolean flag is omitted", () =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(
          Flag.Boolean("verbose").parse({
            flags: {},
            arguments: []
          })
        )

        Assert.instanceOf(error, CliError.MissingOption)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("uses the requested default when a boolean flag is omitted", () =>
      Effect.gen(function*() {
        const flag = Flag.Boolean("verbose").pipe(Flag.withDefault(true))

        const [, value] = yield* flag.parse({
          flags: {},
          arguments: []
        })

        Assert.isTrue(value)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("restores switch behavior with a false default", () =>
      Effect.gen(function*() {
        const flag = Flag.Boolean("verbose").pipe(Flag.withDefault(false))

        const [, value] = yield* flag.parse({
          flags: {},
          arguments: []
        })

        Assert.isFalse(value)
      }).pipe(Effect.provide(TestLayer)))
  })

  it.effect("recognizes the alternate flag declared by orElse", () =>
    Effect.gen(function*() {
      const command = Command.make("app", {
        config: Flag.String("config").pipe(
          Flag.orElse(() => Flag.String("config-url"))
        )
      })

      const parsed = yield* Parser.parseArgs(Lexer.lex(["--config-url", "https://example.com"]), command)

      Assert.isUndefined(parsed.errors)
      Assert.equals(parsed.flags["config-url"], ["https://example.com"])
    }).pipe(Effect.provide(TestLayer)))

  it.effect("reports rejected values for the selected alternative flag", () =>
    Effect.gen(function*() {
      const port = Flag.Int("port").pipe(Flag.orElse(() => Flag.Int("listen-port")))
      const positive = (port: number) => {
        if (port > 0) return port
        throw `got ${port}`
      }
      const cases = [
        [
          Flag.filter(port, (port) => port > 0, (port) => `Expected a positive port, got ${port}`),
          "Expected a positive port, got 0"
        ],
        [
          Flag.mapTryCatch(port, positive, (error) => `Expected a positive port, ${error}`),
          "Expected a positive port, got 0"
        ],
        [
          Flag.withSchema(port, Schema.Int.check(Schema.isGreaterThan(0))),
          "Schema validation failed: Expected a value greater than 0"
        ]
      ] as const

      for (const [flag, message] of cases) {
        const run = Command.runWith(Command.make("app", { port: flag }), { version: "1.0.0" })
        for (const args of [["--port", "0", "--listen-port", "5"], ["--listen-port", "0"]]) {
          const error = yield* Effect.flip(run(args))
          Assert.instanceOf(error, CliError.ShowHelp)
          Assert.strictEquals(error.errors.length, 1)
          Assert.instanceOf(error.errors[0], CliError.ValidationError)
          Assert.strictEquals(error.errors[0].message, message)
        }
      }
    }).pipe(Effect.provide(TestLayer)))

  it.effect("registers and parses the alternate flag declared by orElseResult", () =>
    Effect.gen(function*() {
      const flag = Flag.String("config").pipe(
        Flag.orElseResult(() => Flag.String("config-url"))
      )

      Assert.equals(Param.extractSingleParams(flag).map((param) => param.name), ["config", "config-url"])

      const [, result] = yield* flag.parse({
        flags: { "config-url": ["https://example.com"] },
        arguments: []
      })

      Assert.equals(result, Result.fail("https://example.com"))
    }).pipe(Effect.provide(TestLayer)))

  it.effect("orElse and orElseResult keep the primary error when the alternate is absent", () =>
    Effect.gen(function*() {
      const port = Flag.Int("port")
      const listenPort = () => Flag.Int("listen-port")
      for (
        const flag of [
          Flag.orElse(port, listenPort).pipe(Flag.withDefault(8080)),
          Flag.orElseResult(port, listenPort).pipe(Flag.map(Result.merge), Flag.withDefault(8080))
        ]
      ) {
        const parse = (flags: Record<string, Array<string>>) => flag.parse({ flags, arguments: [] })

        const invalid = yield* Effect.flip(parse({ port: ["wrong"] }))
        Assert.instanceOf(invalid, CliError.InvalidValue)
        Assert.strictEquals(invalid.option, "port")

        const bothInvalid = yield* Effect.flip(parse({ port: ["wrong"], "listen-port": ["bad"] }))
        Assert.instanceOf(bothInvalid, CliError.InvalidValue)
        Assert.strictEquals(bothInvalid.option, "listen-port")

        Assert.strictEquals((yield* parse({}))[1], 8080)
        Assert.strictEquals((yield* parse({ port: ["wrong"], "listen-port": ["13"] }))[1], 13)
      }
    }).pipe(Effect.provide(TestLayer)))

  it("preserves __proto__ as an own makeSingle option", () => {
    const value = { polluted: true }
    const param = Param.makeSingle({
      ["__proto__"]: value,
      kind: Param.flagKind,
      name: "name",
      primitiveType: Primitive.String
    } as any)

    Assert.isTrue(Param.isParam(param))
    Assert.isTrue(Object.hasOwn(param, "__proto__"))
    Assert.strictEquals((param as any)["__proto__"], value)
  })

  describe("optional", () => {
    it.effect("returns none when an optional boolean flag is omitted", () =>
      Effect.gen(function*() {
        const flag = Flag.Boolean("verbose").pipe(Flag.optional)

        const [, value] = yield* flag.parse({
          flags: {},
          arguments: []
        })

        Assert.equals(value, Option.none())
      }).pipe(Effect.provide(TestLayer)))

    it.effect("returns some false when an optional boolean flag is explicitly disabled", () =>
      Effect.gen(function*() {
        const flag = Flag.Boolean("verbose").pipe(Flag.optional)

        const [, value] = yield* flag.parse({
          flags: { verbose: ["false"] },
          arguments: []
        })

        Assert.equals(value, Option.some(false))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("supports alternative flags", () =>
      Effect.gen(function*() {
        const flag = Flag.String("config").pipe(
          Flag.orElse(() => Flag.String("config-url")),
          Flag.optional
        )

        const [, value] = yield* flag.parse({ flags: { config: ["config.json"] }, arguments: [] })

        Assert.equals(value, Option.some("config.json"))
      }).pipe(Effect.provide(TestLayer)))
  })

  it.effect("uses the default when a required variadic argument is omitted", () =>
    Effect.gen(function*() {
      const argument = Argument.String("files").pipe(
        Argument.atLeast(1),
        Argument.withDefault(["README.md"])
      )

      const result = yield* argument.parse({ flags: {}, arguments: [] })

      Assert.equals(result, [[], ["README.md"]])
    }).pipe(Effect.provide(TestLayer)))

  it.effect("rejects repeated occurrences of a single-valued flag", () =>
    Effect.gen(function*() {
      const flag = Flag.Int("window-minutes")

      for (const values of [["2", "3"], ["2", "not-an-integer"]]) {
        const error = yield* Effect.flip(flag.parse({ flags: { "window-minutes": values }, arguments: [] }))
        Assert.instanceOf(error, CliError.InvalidValue)
        Assert.strictEquals(error.option, "window-minutes")
        Assert.strictEquals(error.value, "2 occurrences")
      }
    }).pipe(Effect.provide(TestLayer)))

  describe("withFallbackPrompt", () => {
    it.effect("prompts for missing flag values and preserves remaining args", () =>
      Effect.gen(function*() {
        const prompt = Prompt.String({ message: "Name" })
        const flag = Flag.String("name").pipe(Flag.withFallbackPrompt(prompt))

        yield* TestTerminal.inputText("Chandra\n")

        const [remaining, value] = yield* flag.parse({
          flags: {},
          arguments: ["tail"]
        })

        Assert.strictEquals(value, "Chandra")
        Assert.equals(remaining, ["tail"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("does not prompt when flag value is provided", () =>
      Effect.gen(function*() {
        const prompt = Prompt.String({ message: "Name" })
        const flag = Flag.String("name").pipe(Flag.withFallbackPrompt(prompt))

        const [, value] = yield* flag.parse({
          flags: { name: ["Ava"] },
          arguments: []
        })

        Assert.strictEquals(value, "Ava")
      }).pipe(Effect.provide(TestLayer)))

    it.effect("prompts for missing arguments", () =>
      Effect.gen(function*() {
        const prompt = Prompt.String({ message: "File" })
        const argument = Argument.String("file").pipe(Argument.withFallbackPrompt(prompt))

        yield* TestTerminal.inputText("notes.txt\n")

        const [remaining, value] = yield* argument.parse({
          flags: {},
          arguments: []
        })

        Assert.strictEquals(value, "notes.txt")
        Assert.equals(remaining, [])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("builds flag fallback prompts from effects lazily", () =>
      Effect.gen(function*() {
        const calls = yield* Ref.make(0)
        const prompt = Effect.gen(function*() {
          yield* Ref.update(calls, (n) => n + 1)
          return Prompt.String({ message: "Name from effect" })
        })

        const flag = Flag.String("name").pipe(Flag.withFallbackPrompt(prompt))

        const [, provided] = yield* flag.parse({
          flags: { name: ["Ava"] },
          arguments: []
        })
        Assert.strictEquals(provided, "Ava")
        Assert.strictEquals(yield* Ref.get(calls), 0)

        yield* TestTerminal.inputText("Mia\n")

        const [remaining, prompted] = yield* flag.parse({
          flags: {},
          arguments: ["tail"]
        })

        Assert.strictEquals(prompted, "Mia")
        Assert.equals(remaining, ["tail"])
        Assert.strictEquals(yield* Ref.get(calls), 1)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("builds argument fallback prompts from effects lazily", () =>
      Effect.gen(function*() {
        const calls = yield* Ref.make(0)
        const prompt = Effect.gen(function*() {
          yield* Ref.update(calls, (n) => n + 1)
          return Prompt.String({ message: "File from effect" })
        })

        const argument = Argument.String("file").pipe(Argument.withFallbackPrompt(prompt))

        const [providedRemaining, provided] = yield* argument.parse({
          flags: {},
          arguments: ["notes.txt", "tail"]
        })
        Assert.strictEquals(provided, "notes.txt")
        Assert.equals(providedRemaining, ["tail"])
        Assert.strictEquals(yield* Ref.get(calls), 0)

        yield* TestTerminal.inputText("draft.md\n")

        const [promptedRemaining, prompted] = yield* argument.parse({
          flags: {},
          arguments: []
        })

        Assert.strictEquals(prompted, "draft.md")
        Assert.equals(promptedRemaining, [])
        Assert.strictEquals(yield* Ref.get(calls), 1)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("propagates errors from effectful fallback prompt creation", () =>
      Effect.gen(function*() {
        const failure = new CliError.UserError({
          cause: "failed to build prompt"
        })
        const prompt = Effect.fail(failure)

        const flag = Flag.String("name").pipe(Flag.withFallbackPrompt(prompt))

        const error = yield* Effect.flip(
          flag.parse({
            flags: {},
            arguments: []
          })
        )

        Assert.strictEquals(error, failure)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("prefers defaults over fallback prompts", () =>
      Effect.gen(function*() {
        const prompt = Prompt.String({ message: "Name" })
        const flag = Flag.String("name").pipe(
          Flag.withDefault("guest"),
          Flag.withFallbackPrompt(prompt)
        )

        const [, value] = yield* flag.parse({
          flags: {},
          arguments: []
        })

        Assert.strictEquals(value, "guest")
      }).pipe(Effect.provide(TestLayer)))

    it.effect("does not prompt for invalid flag values", () =>
      Effect.gen(function*() {
        const prompt = Prompt.String({ message: "Count" })
        const flag = Flag.Int("count").pipe(Flag.withFallbackPrompt(prompt))

        const error = yield* Effect.flip(
          flag.parse({
            flags: { count: ["nope"] },
            arguments: []
          })
        )

        Assert.instanceOf(error, CliError.InvalidValue)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("does not prompt for invalid argument values", () =>
      Effect.gen(function*() {
        const prompt = Prompt.String({ message: "Count" })
        const argument = Argument.Int("count").pipe(Argument.withFallbackPrompt(prompt))

        const error = yield* Effect.flip(
          argument.parse({
            flags: {},
            arguments: ["nope"]
          })
        )

        Assert.instanceOf(error, CliError.InvalidValue)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("prompts for missing boolean flags", () =>
      Effect.gen(function*() {
        const prompt = Prompt.Confirm({ message: "Verbose" })
        const flag = Flag.Boolean("verbose").pipe(Flag.withFallbackPrompt(prompt))

        yield* TestTerminal.inputKey("y")

        const [, value] = yield* flag.parse({
          flags: {},
          arguments: []
        })

        Assert.isTrue(value)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("uses an explicitly disabled boolean before prompting", () =>
      Effect.gen(function*() {
        const prompt = Prompt.Confirm({ message: "Verbose" })
        const flag = Flag.Boolean("verbose").pipe(Flag.withFallbackPrompt(prompt))

        const [, value] = yield* flag.parse({
          flags: { verbose: ["false"] },
          arguments: []
        })

        Assert.isFalse(value)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("returns MissingOption when prompt is cancelled", () =>
      Effect.gen(function*() {
        const prompt = Prompt.String({ message: "Name" })
        const flag = Flag.String("name").pipe(Flag.withFallbackPrompt(prompt))

        yield* TestTerminal.inputKey("c", { ctrl: true })

        const error = yield* Effect.flip(
          flag.parse({
            flags: {},
            arguments: []
          })
        )

        Assert.instanceOf(error, CliError.MissingOption)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("returns MissingArgument when argument prompt is cancelled", () =>
      Effect.gen(function*() {
        const prompt = Prompt.String({ message: "File" })
        const argument = Argument.String("file").pipe(Argument.withFallbackPrompt(prompt))

        yield* TestTerminal.inputKey("c", { ctrl: true })

        const error = yield* Effect.flip(
          argument.parse({
            flags: {},
            arguments: []
          })
        )

        Assert.instanceOf(error, CliError.MissingArgument)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("returns the missing error without prompting when the terminal cannot prompt", () =>
      Effect.gen(function*() {
        const calls = yield* Ref.make(0)
        const prompt = Effect.gen(function*() {
          yield* Ref.update(calls, (n) => n + 1)
          return Prompt.String({ message: "Value" })
        })
        const flag = Flag.String("name").pipe(Flag.withFallbackPrompt(prompt))
        const argument = Argument.String("file").pipe(Argument.withFallbackPrompt(prompt))

        yield* TestTerminal.inputKey("c", { ctrl: true })

        const flagError = yield* Effect.flip(flag.parse({ flags: {}, arguments: [] }))
        const argumentError = yield* Effect.flip(argument.parse({ flags: {}, arguments: [] }))

        Assert.instanceOf(flagError, CliError.MissingOption)
        Assert.instanceOf(argumentError, CliError.MissingArgument)
        Assert.strictEquals(yield* Ref.get(calls), 0)
        Assert.equals(yield* TestTerminal.output, [])
      }).pipe(
        Effect.provideService(TerminalCapabilities.TerminalCapabilities, {
          canColor: false,
          canAnimate: false,
          canPrompt: false
        }),
        Effect.provide(TestLayer)
      ))
  })

  describe("withFallbackConfig", () => {
    it.effect("uses ConfigProvider when a boolean flag is missing", () => {
      const provider = ConfigProvider.fromEnv({
        env: {
          VERBOSE: "true"
        }
      })

      return Effect.gen(function*() {
        const flag = Flag.Boolean("verbose").pipe(
          Flag.withFallbackConfig(Config.Boolean("VERBOSE"))
        )

        const [, value] = yield* flag.parse({
          flags: {},
          arguments: []
        })

        Assert.isTrue(value)
      }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, provider),
        Effect.provide(TestLayer)
      )
    })

    it.effect("uses an explicitly disabled boolean before reading config fallbacks", () => {
      const provider = ConfigProvider.fromEnv({
        env: {
          VERBOSE: "true"
        }
      })

      return Effect.gen(function*() {
        const flag = Flag.Boolean("verbose").pipe(
          Flag.withFallbackConfig(Config.Boolean("VERBOSE"))
        )

        const [, value] = yield* flag.parse({
          flags: { verbose: ["false"] },
          arguments: []
        })

        Assert.isFalse(value)
      }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, provider),
        Effect.provide(TestLayer)
      )
    })

    it.effect("uses ConfigProvider when a flag is missing", () => {
      const provider = ConfigProvider.fromEnv({
        env: {
          NAME: "Ava"
        }
      })

      return Effect.gen(function*() {
        const flag = Flag.String("name").pipe(
          Flag.withFallbackConfig(Config.String("NAME"))
        )

        const [, value] = yield* flag.parse({
          flags: {},
          arguments: []
        })

        Assert.strictEquals(value, "Ava")
      }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, provider),
        Effect.provide(TestLayer)
      )
    })

    it.effect("uses flag values before reading config fallbacks", () => {
      const provider = ConfigProvider.fromEnv({
        env: {
          NAME: "Ava"
        }
      })

      return Effect.gen(function*() {
        const flag = Flag.String("name").pipe(
          Flag.withFallbackConfig(Config.String("NAME"))
        )

        const [, value] = yield* flag.parse({
          flags: { name: ["Maya"] },
          arguments: []
        })

        Assert.strictEquals(value, "Maya")
      }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, provider),
        Effect.provide(TestLayer)
      )
    })

    it.effect("uses ConfigProvider when an argument is missing", () => {
      const provider = ConfigProvider.fromEnv({
        env: {
          REPOSITORY: "repo"
        }
      })

      return Effect.gen(function*() {
        const argument = Argument.String("repository").pipe(
          Argument.withFallbackConfig(Config.String("REPOSITORY"))
        )

        const [, value] = yield* argument.parse({
          flags: {},
          arguments: []
        })

        Assert.strictEquals(value, "repo")
      }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, provider),
        Effect.provide(TestLayer)
      )
    })

    it.effect("returns MissingOption when config is missing", () => {
      const provider = ConfigProvider.fromEnv({ env: {} })

      return Effect.gen(function*() {
        const flag = Flag.String("name").pipe(
          Flag.withFallbackConfig(Config.String("NAME"))
        )

        const error = yield* Effect.flip(
          flag.parse({
            flags: {},
            arguments: []
          })
        )

        Assert.instanceOf(error, CliError.MissingOption)
      }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, provider),
        Effect.provide(TestLayer)
      )
    })

    it.effect("returns InvalidValue when config fails to parse", () => {
      const provider = ConfigProvider.fromEnv({
        env: {
          COUNT: "nope"
        }
      })

      return Effect.gen(function*() {
        const flag = Flag.Int("count").pipe(
          Flag.withFallbackConfig(Config.Int("COUNT"))
        )

        const error = yield* Effect.flip(
          flag.parse({
            flags: {},
            arguments: []
          })
        )

        Assert.instanceOf(error, CliError.InvalidValue)
      }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, provider),
        Effect.provide(TestLayer)
      )
    })
  })
})
