import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Exit, FileSystem, Layer, Option, Path, Redacted, Runtime, Schema, Stdio } from "effect"
import {
  Argument,
  CliConfig,
  CliError,
  CliOutput,
  Command,
  Flag,
  GlobalFlag,
  Prompt,
  TerminalCapabilities
} from "effect/cli"
import { toImpl } from "effect/cli/internal/command"
import { ChildProcessSpawner } from "effect/process"
import { Assert, TestConsole, TestTerminal } from "effect/testing"
import { withIgnoredProperties } from "../utils/structFields.ts"
import * as Cli from "./fixtures/ComprehensiveCli.ts"
import * as TestActions from "./services/TestActions.ts"

const ActionsLayer = TestActions.layer
const ConsoleLayer = TestConsole.layer
const FileSystemLayer = FileSystem.layerNoop({})
const PathLayer = Path.layer
const TerminalLayer = TestTerminal.layer()
const CliOutputLayer = CliOutput.layer(
  CliOutput.defaultFormatter({
    colors: false
  })
)

const TestLayer = Layer.mergeAll(
  ActionsLayer,
  ConsoleLayer,
  FileSystemLayer,
  PathLayer,
  TerminalLayer,
  CliOutputLayer,
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() => Effect.die("Not implemented"))
  ),
  Stdio.layerTest({})
)

const TestLayerWithoutFormatter = Layer.mergeAll(
  ActionsLayer,
  ConsoleLayer,
  FileSystemLayer,
  PathLayer,
  TerminalLayer,
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() => Effect.die("Not implemented"))
  ),
  Stdio.layerTest({})
)

describe("Command", () => {
  it.effect("omits styles from wizard headings and command blocks when colors are disabled", () =>
    Effect.gen(function*() {
      const command = Command.make("greet", { name: Flag.String("name") }, () => Effect.void)

      yield* TestTerminal.inputText("Alice\n\n")
      yield* Command.runWith(command, { version: "1.0.0" })(["--wizard"])

      const logs = (yield* TestConsole.logLines).join("\n")
      Assert.includes(logs, "$ greet --name Alice")
      Assert.notMatch(logs, new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`))
    }).pipe(Effect.provide([TestLayer, Layer.succeed(Prompt.Theme, Prompt.makeTheme({ colors: false }))])))

  describe("annotations", () => {
    it.effect("should expose annotations in help docs", () =>
      Effect.gen(function*() {
        const Team = Context.Service<never, string>("effect/test/unstable/cli/Team")
        const Priority = Context.Service<never, number>("effect/test/unstable/cli/Priority")
        const docs: Array<Parameters<CliOutput.Formatter["formatHelpDoc"]>[0]> = []

        const formatter: CliOutput.Formatter = {
          ...CliOutput.defaultFormatter({ colors: false }),
          formatHelpDoc: (doc) => {
            docs.push(doc)
            return ""
          }
        }

        const command = Command.make("deploy").pipe(
          Command.annotate(Team, "runtime"),
          Command.annotateMerge(Context.make(Priority, 2))
        )

        yield* Command.runWith(command, { version: "1.0.0" })(["--help"]).pipe(
          Effect.provide(TestLayerWithoutFormatter),
          Effect.provideService(CliOutput.Formatter, formatter)
        )

        Assert.strictEquals(docs.length, 1)
        const annotations = docs[0].annotations
        Assert.strictEquals(Context.get(annotations, Team), "runtime")
        Assert.strictEquals(Context.get(annotations, Priority), 2)
      }))

    it.effect("should keep annotations when adding subcommands", () =>
      Effect.gen(function*() {
        const Scope = Context.Service<never, string>("effect/test/unstable/cli/Scope")
        const docs: Array<Parameters<CliOutput.Formatter["formatHelpDoc"]>[0]> = []

        const formatter: CliOutput.Formatter = {
          ...CliOutput.defaultFormatter({ colors: false }),
          formatHelpDoc: (doc) => {
            docs.push(doc)
            return ""
          }
        }

        const child = Command.make("child").pipe(Command.annotate(Scope, "child"))
        const command = Command.make("root").pipe(
          Command.annotate(Scope, "root"),
          Command.withSubcommands([child])
        )

        const run = Command.runWith(command, { version: "1.0.0" })

        yield* run(["--help"]).pipe(
          Effect.provide(TestLayerWithoutFormatter),
          Effect.provideService(CliOutput.Formatter, formatter)
        )

        yield* run(["child", "--help"]).pipe(
          Effect.provide(TestLayerWithoutFormatter),
          Effect.provideService(CliOutput.Formatter, formatter)
        )

        Assert.strictEquals(docs.length, 2)
        Assert.strictEquals(Context.get(docs[0].annotations, Scope), "root")
        Assert.strictEquals(Context.get(docs[1].annotations, Scope), "child")
      }))
  })

  describe("run", () => {
    it.effect("should invoke the wizard programmatically from a command handler", () =>
      Effect.gen(function*() {
        const captured: Array<ReadonlyArray<string>> = []
        const target = Command.make("greet", {
          name: Flag.String("name"),
          count: Argument.Int("count")
        })
        const command = Command.make("launcher", {}, () =>
          Effect.flatMap(Command.wizard(target), (args) =>
            Effect.sync(() => {
              captured.push(args)
            })))

        yield* TestTerminal.inputText("Alice\n2\n")
        yield* Command.runWith(command, { version: "1.0.0" })([])

        Assert.equals(captured, [["greet", "--name", "Alice", "--", "2"]])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should run wizard-generated arguments with --wizard", () =>
      Effect.gen(function*() {
        const captured: Array<string> = []
        const command = Command.make("greet", {
          name: Flag.String("name")
        }, ({ name }) => Effect.sync(() => captured.push(name)))

        yield* TestTerminal.inputText("Alice Smith\n\n")
        yield* Command.runWith(command, { version: "1.0.0" })(["--wizard"])

        Assert.equals(captured, ["Alice Smith"])
        const output = [...yield* TestConsole.logLines, ...yield* TestTerminal.output].join("\n")
        Assert.includes(output, "Command wizard")
        Assert.includes(output, "Build a command interactively. Press Ctrl+C to cancel.")
        Assert.includes(output, "Current command")
        Assert.includes(output, "ROOT")
        Assert.includes(output, "FLAGS")
        Assert.includes(output, "Name (--name)")
        Assert.includes(output, "Command ready")
        Assert.includes(output, "$ greet --name 'Alice Smith'")
        Assert.includes(output, "Run this command?")
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should parse negative numbers as flag and argument values", () =>
      Effect.gen(function*() {
        const captured: Array<readonly [number, number, number]> = []
        const command = Command.make("geo", {
          lat: Flag.Finite("lat"),
          lon: Flag.Finite("lon"),
          offset: Argument.Int("offset")
        }, ({ lat, lon, offset }) => Effect.sync(() => captured.push([lat, lon, offset])))

        yield* Command.runWith(command, { version: "1.0.0" })(["--lat", "-40.41", "--lon", "-3.70", "-2"])

        Assert.equals(captured, [[-40.41, -3.7, -2]])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should run negative integer flag values with --wizard", () =>
      Effect.gen(function*() {
        const captured: Array<number> = []
        const command = Command.make("demo", {
          offset: Flag.Int("offset")
        }, ({ offset }) => Effect.sync(() => captured.push(offset)))

        yield* TestTerminal.inputText("-2\n\n")
        yield* Command.runWith(command, { version: "1.0.0" })(["--wizard"])

        Assert.equals(captured, [-2])
        const output = [...yield* TestConsole.logLines, ...yield* TestTerminal.output].join("\n")
        Assert.includes(output, "$ demo --offset=-2")
      }).pipe(Effect.provide(TestLayer)))

    for (
      const { args: expectedArgs, value } of [
        { value: "-v", args: ["--value=-v"] },
        { value: "--verbose", args: ["--value=--verbose"] },
        { value: "--", args: ["--value=--"] },
        { value: "--mode=x=y", args: ["--value=--mode=x=y"] },
        { value: "plain", args: ["--value", "plain"] },
        { value: "", args: ["--value", ""] },
        { value: "-", args: ["--value", "-"] }
      ]
    ) {
      it.effect(`should round trip wizard flag value ${JSON.stringify(value)}`, () =>
        Effect.gen(function*() {
          const captured: Array<string> = []
          const command = Command.make("demo", {
            value: Flag.String("value")
          }, ({ value }) => Effect.sync(() => captured.push(value)))

          yield* TestTerminal.inputText(`${value}\n`)
          const args = yield* Command.wizard(command)

          Assert.equals(args, ["demo", ...expectedArgs])
          yield* Command.runWith(command, { version: "1.0.0" })(args.slice(1))
          Assert.equals(captured, [value])
        }).pipe(Effect.provide(TestLayer)))
    }

    it.effect("should round trip mixed repeated wizard flag values", () =>
      Effect.gen(function*() {
        const values = ["-v", "plain", "--name=x", ""]
        const captured: Array<ReadonlyArray<string>> = []
        const command = Command.make("demo", {
          value: Flag.String("value").pipe(Flag.atLeast(1))
        }, ({ value }) => Effect.sync(() => captured.push(value)))

        yield* TestTerminal.inputKey("backspace")
        yield* TestTerminal.inputText(`4\n${values.join("\n")}\n`)
        const args = yield* Command.wizard(command)

        Assert.equals(args, ["demo", "--value=-v", "--value", "plain", "--value=--name=x", "--value", ""])
        yield* Command.runWith(command, { version: "1.0.0" })(args.slice(1))
        Assert.equals(captured, [values])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should redact option-looking values in wizard command output", () =>
      Effect.gen(function*() {
        const secret = "-hunter2-secret"
        const captured: Array<readonly [string, string]> = []
        const command = Command.make("login", {
          password: Flag.Redacted("password"),
          account: Argument.String("account")
        }, ({ account, password }) =>
          Effect.sync(() => {
            captured.push([Redacted.value(password), account])
          }))

        yield* TestTerminal.inputText(`${secret}\nalice\n\n`)
        yield* Command.runWith(command, { version: "1.0.0" })(["--wizard"])

        const output = [...yield* TestConsole.logLines, ...yield* TestTerminal.output].join("\n")
        const currentCommand = output.slice(output.indexOf("Current command"), output.indexOf("Command ready"))
        const commandReady = output.slice(output.indexOf("Command ready"))

        Assert.equals(captured, [[secret, "alice"]])
        Assert.includes(currentCommand, "--password=<redacted>")
        Assert.includes(commandReady, "--password=<redacted>")
        Assert.notIncludes(output, secret)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should print a message when wizard mode is cancelled", () =>
      Effect.gen(function*() {
        let invoked = false
        const command = Command.make("greet", {
          name: Flag.String("name")
        }, () =>
          Effect.sync(() => {
            invoked = true
          }))

        yield* TestTerminal.inputKey("c", { ctrl: true })
        yield* Command.runWith(command, { version: "1.0.0" })(["--wizard"])

        const output = [...yield* TestConsole.logLines, ...yield* TestTerminal.output].join("\n")
        Assert.isFalse(invoked)
        Assert.includes(output, "Wizard cancelled.")
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should render boolean wizard values consistently", () =>
      Effect.gen(function*() {
        const captured: Array<boolean> = []
        const command = Command.make("deploy", {
          dryRun: Flag.Boolean("dry-run")
        }, ({ dryRun }) => Effect.sync(() => captured.push(dryRun)))

        yield* TestTerminal.inputText("y\n")
        yield* Command.runWith(command, { version: "1.0.0" })(["--wizard"])

        const output = [...yield* TestConsole.logLines, ...yield* TestTerminal.output].join("\n")
        Assert.equals(captured, [true])
        Assert.includes(output, "Dry run (--dry-run)")
        Assert.includes(output, "deploy --dry-run true")
        Assert.notIncludes(output, "on / off")
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should start wizard mode at a selected subcommand", () =>
      Effect.gen(function*() {
        const captured: Array<string> = []
        const child = Command.make("child", {
          value: Argument.String("value")
        }, ({ value }) => Effect.sync(() => captured.push(value)))
        const command = Command.make("root").pipe(Command.withSubcommands([child]))

        yield* TestTerminal.inputText("selected\n\n")
        yield* Command.runWith(command, { version: "1.0.0" })(["child", "--wizard"])

        Assert.equals(captured, ["selected"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should replace typed flags and arguments with wizard answers", () =>
      Effect.gen(function*() {
        const captured: Array<readonly [string, string]> = []
        const command = Command.make("demo", {
          name: Flag.String("name"),
          value: Argument.String("value")
        }, ({ name, value }) => Effect.sync(() => captured.push([name, value])))

        yield* TestTerminal.inputText("prompted\nprompted\n\n")
        yield* Command.runWith(command, { version: "1.0.0" })([
          "--name",
          "typed",
          "typed",
          "--wizard"
        ])

        Assert.equals(captured, [["prompted", "prompted"]])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should preserve inherited clustered flags before a boolean-looking wizard answer", () =>
      Effect.gen(function*() {
        const captured: Array<readonly [boolean, boolean, string]> = []
        const root = Command.make("root").pipe(
          Command.withSharedFlags({
            silent: Flag.Boolean("silent").pipe(Flag.withAlias("s")),
            ipv4: Flag.Boolean("ipv4").pipe(Flag.withAlias("4"))
          })
        )
        const child = Command.make("child", { value: Argument.String("value") }, ({ value }) =>
          Effect.gen(function*() {
            const { silent, ipv4 } = yield* root
            captured.push([silent, ipv4, value])
          }))
        const command = root.pipe(Command.withSubcommands([child]))

        yield* TestTerminal.inputText("false\n\n")
        yield* Command.runWith(command, { version: "1.0.0" })([
          "child",
          "-s4",
          "typed",
          "--wizard"
        ])

        Assert.equals(captured, [[true, true, "false"]])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should reject --completions without a shell", () =>
      Effect.gen(function*() {
        let invoked = false
        const command = Command.make("demo", {}, () =>
          Effect.sync(() => {
            invoked = true
          }))

        yield* Command.runWith(command, { version: "1.0.0" })(["--completions"]).pipe(Effect.ignore)

        const stderr = yield* TestConsole.errorLines
        Assert.isFalse(invoked)
        Assert.isTrue(
          stderr.some((line) =>
            String(line).includes(
              "Missing value for flag --completions. Expected: bash | zsh | fish | powershell | sh | pwsh"
            )
          )
        )
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should print PowerShell completions for --completions pwsh", () =>
      Effect.gen(function*() {
        const command = Command.make("demo")

        yield* Command.runWith(command, { version: "1.0.0" })(["--completions", "pwsh"])

        const stdout = (yield* TestConsole.logLines).join("\n")
        Assert.includes(stdout, "Register-ArgumentCompleter -Native -CommandName 'demo'")
      }).pipe(Effect.provide(TestLayer)))

    const missingValueCases: ReadonlyArray<{
      readonly flag: Flag.Flag<unknown>
      readonly name: string
      readonly expected: string
    }> = [
      { flag: Flag.String("name").pipe(Flag.optional), name: "name", expected: "string" },
      { flag: Flag.Int("count").pipe(Flag.optional), name: "count", expected: "integer" },
      { flag: Flag.Path("config").pipe(Flag.optional), name: "config", expected: "path" },
      { flag: Flag.KeyValuePair("env").pipe(Flag.optional), name: "env", expected: "key=value" }
    ]

    for (const { expected, flag, name } of missingValueCases) {
      it.effect(`should reject --${name} without a ${expected} value`, () =>
        Effect.gen(function*() {
          let invoked = false
          const command = Command.make("demo", { value: flag }, () =>
            Effect.sync(() => {
              invoked = true
            }))

          yield* Command.runWith(command, { version: "1.0.0" })([`--${name}`]).pipe(Effect.ignore)

          const stderr = yield* TestConsole.errorLines
          Assert.isFalse(invoked)
          Assert.isTrue(
            stderr.some((line) => String(line).includes(`Missing value for flag --${name}. Expected: ${expected}`))
          )
        }).pipe(Effect.provide(TestLayer)))
    }

    it.effect("should render invalid choice values without doubling the Expected prefix", () =>
      Effect.gen(function*() {
        let invoked = false
        const command = Command.make("demo", {
          size: Flag.Literals("size", ["small", "medium", "large"])
        }, () =>
          Effect.sync(() => {
            invoked = true
          }))

        yield* Command.runWith(command, { version: "1.0.0" })(["--size", "bogus"]).pipe(Effect.ignore)

        const stderr = yield* TestConsole.errorLines
        Assert.isFalse(invoked)
        Assert.isTrue(
          stderr.some((line) =>
            String(line).includes(`Invalid value for flag --size: "bogus". Expected: "small" | "medium" | "large"`)
          )
        )
      }).pipe(Effect.provide(TestLayer)))

    describe("withOptionalValue", () => {
      const watchFlag = Flag.Literals("watch", ["first-failure", "until-done"]).pipe(
        Flag.withAlias("w"),
        Flag.withOptionalValue("first-failure")
      )

      it.effect("uses the optional value for a bare flag without consuming the next token", () =>
        Effect.gen(function*() {
          const captured: Array<unknown> = []
          const command = Command.make("app", {
            watch: watchFlag,
            files: Argument.String("file").pipe(Argument.variadic())
          }, (config) => Effect.sync(() => captured.push(config)))
          const run = Command.runWith(command, { version: "1.0.0" })

          yield* run(["-w", "until-done"])
          yield* run(["--watch=until-done"])

          Assert.equals(captured, [
            { watch: "first-failure", files: ["until-done"] },
            { watch: "until-done", files: [] }
          ])
        }).pipe(Effect.provide(TestLayer)))

      it.effect("does not consume a boolean literal after a negated flag", () =>
        Effect.gen(function*() {
          const captured: Array<unknown> = []
          const command = Command.make("app", {
            watch: Flag.Boolean("watch").pipe(Flag.withOptionalValue("true")),
            files: Argument.String("file").pipe(Argument.variadic())
          }, (config) => Effect.sync(() => captured.push(config)))

          yield* Command.runWith(command, { version: "1.0.0" })(["--no-watch", "false"])

          Assert.equals(captured, [{ watch: false, files: ["false"] }])
        }).pipe(Effect.provide(TestLayer)))

      it.effect("emits the wizard value inline", () =>
        Effect.gen(function*() {
          const captured: Array<ReadonlyArray<string>> = []
          const target = Command.make("app", { watch: watchFlag })
          const command = Command.make("launcher", {}, () =>
            Effect.flatMap(Command.wizard(target), (args) =>
              Effect.sync(() => {
                captured.push(args)
              })))

          yield* TestTerminal.inputKey("down")
          yield* TestTerminal.inputKey("enter")
          yield* Command.runWith(command, { version: "1.0.0" })([])

          Assert.equals(captured, [["app", "--watch=until-done"]])
        }).pipe(Effect.provide(TestLayer)))
    })

    it.effect("should execute handler with parsed config", () =>
      Effect.gen(function*() {
        const path = yield* Path.Path
        const resolvedSrc = path.resolve("src.txt")
        const resolvedDest = path.resolve("dest.txt")

        yield* Cli.run(["copy", "src.txt", "dest.txt", "--recursive", "--force"])

        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 1)
        Assert.equals(actions[0], {
          command: "copy",
          details: {
            source: resolvedSrc,
            destination: resolvedDest,
            recursive: true,
            force: true,
            bufferSize: 64
          }
        })
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should handle nested config in handler", () =>
      Effect.gen(function*() {
        const username = "john_doe"
        const email = "john@example.com"
        const role = "admin"

        yield* Cli.run(["admin", "users", "create", username, email, "--role", role, "--notify"])

        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 1)
        Assert.equals(actions[0], {
          command: "users create",
          details: { username, email: Option.some(email), role, notify: true }
        })
      }).pipe(Effect.provide(TestLayer)))

    it.effect("preserves enumerable symbol fields in nested and shared command configs", () =>
      Effect.gen(function*() {
        const nested = Symbol("nested")
        const count = Symbol("count")
        const shared = Symbol("shared")
        const received: Array<unknown> = []
        const command = Command.make(
          "test",
          withIgnoredProperties({
            name: Flag.String("name"),
            [nested]: withIgnoredProperties({ [count]: Flag.Int("count") })
          })
        ).pipe(
          Command.withSharedFlags(withIgnoredProperties({ [shared]: Flag.String("format") })),
          Command.withHandler((config) => Effect.sync(() => received.push(config)))
        )

        yield* Command.runWith(command, { version: "1.0.0" })(["--name", "value", "--count", "2", "--format", "json"])

        Assert.equals(received, [{ name: "value", [nested]: { [count]: 2 }, [shared]: "json" }])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should work with effectful handlers", () =>
      Effect.gen(function*() {
        const files = ["file1.txt", "file2.txt", "dir/"]

        yield* Cli.run(["remove", ...files, "--recursive", "--force", "--verbose"])

        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 1)
        Assert.equals(actions[0], {
          command: "remove",
          details: {
            files,
            recursive: true,
            force: true,
            verbose: true
          }
        })
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should work with option aliases in handler", () =>
      Effect.gen(function*() {
        const config = "build.json"
        const output = "dist/"

        yield* Cli.run(["build", "-o", output, "-v", "-f", config])

        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 1)
        Assert.equals(actions[0], {
          command: "build",
          details: { output, verbose: true, config }
        })
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should merge repeated key=value flags into a single record", () =>
      Effect.gen(function*() {
        const captured: Array<Record<string, string>> = []

        const command = Command.make("env", {
          env: Flag.KeyValuePair("env")
        }, (config) =>
          Effect.sync(() => {
            captured.push(config.env)
          }))

        const runCommand = Command.runWith(command, {
          version: "1.0.0"
        })

        yield* runCommand([
          "--env",
          "foo=bar",
          "--env",
          "cool=dude"
        ])

        Assert.equals(captured, [{ foo: "bar", cool: "dude" }])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should merge key=value flags even when interleaved with other options", () =>
      Effect.gen(function*() {
        const captured: Array<Record<string, unknown>> = []

        const command = Command.make("env", {
          env: Flag.KeyValuePair("env"),
          verbose: Flag.Boolean("verbose"),
          profile: Flag.String("profile")
        }, (config) =>
          Effect.sync(() => {
            captured.push(config)
          }))

        const runCommand = Command.runWith(command, {
          version: "1.0.0"
        })

        yield* runCommand([
          "--env",
          "foo=bar",
          "--profile",
          "dev",
          "--env",
          "cool=dude",
          "--verbose",
          "--env",
          "zip=zop"
        ])

        Assert.equals(captured, [{
          env: { foo: "bar", cool: "dude", zip: "zop" },
          verbose: true,
          profile: "dev"
        }])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should expose setting global flags to command handlers", () =>
      Effect.gen(function*() {
        const Region = GlobalFlag.Setting("region")({
          flag: Flag.String("region").pipe(Flag.optional)
        })
        const captured: Array<Option.Option<string>> = []

        const command = Command.make("deploy", {}, () =>
          Effect.gen(function*() {
            captured.push(yield* Region)
          })).pipe(
            Command.withGlobalFlags([Region])
          )

        const runCommand = Command.runWith(command, {
          version: "1.0.0"
        })

        yield* runCommand(["--region", "us-east-1"])
        yield* runCommand([])

        Assert.equals(captured, [Option.some("us-east-1"), Option.none()])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should expose setting global flags with Flag.withDefault", () =>
      Effect.gen(function*() {
        const Region = GlobalFlag.Setting("region")({
          flag: Flag.String("region").pipe(Flag.withDefault("us-west-2"))
        })
        const captured: Array<string> = []

        const command = Command.make("deploy", {}, () =>
          Effect.gen(function*() {
            captured.push(yield* Region)
          })).pipe(
            Command.withGlobalFlags([Region])
          )

        const runCommand = Command.runWith(command, {
          version: "1.0.0"
        })

        yield* runCommand(["--region", "eu-west-1"])
        yield* runCommand([])

        Assert.equals(captured, ["eu-west-1", "us-west-2"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should configure built-in global flags per run", () =>
      Effect.gen(function*() {
        const command = Command.make("app", {}, () => Effect.void)
        const runCommand = Command.runWith(command, { version: "1.0.0" })
        const config = CliConfig.make({
          builtIns: GlobalFlag.BuiltIns.filter((flag) => flag !== GlobalFlag.LogLevel)
        })

        yield* runCommand(["--help"]).pipe(Effect.provide(CliConfig.layer(config)))
        const configuredHelp = yield* TestConsole.logLines
        Assert.isFalse(configuredHelp.some((line) => String(line).includes("--log-level")))

        yield* runCommand(["--log-level", "debug"]).pipe(
          Effect.provideService(CliConfig.CliConfig, config),
          Effect.ignore
        )
        const errors = yield* TestConsole.errorLines
        Assert.isTrue(errors.some((line) => String(line).includes("Unrecognized flag: --log-level")))

        const helpCountBeforeDefault = (yield* TestConsole.logLines).length
        yield* runCommand(["--help"])
        const allHelp = yield* TestConsole.logLines
        const defaultHelp = allHelp.slice(helpCountBeforeDefault)
        Assert.isTrue(defaultHelp.some((line) => String(line).includes("--log-level")))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should support mixed action and setting global flags", () =>
      Effect.gen(function*() {
        const actions: Array<boolean> = []
        const captured: Array<string> = []
        let handlerInvocations = 0

        const VerboseAction = GlobalFlag.Action({
          flag: Flag.Boolean("verbose").pipe(Flag.withDefault(false)),
          run: (value) =>
            Effect.sync(() => {
              actions.push(value)
            })
        })
        const Format = GlobalFlag.Setting("format")({
          flag: Flag.String("format").pipe(Flag.withDefault("text"))
        })

        const command = Command.make("deploy", {}, () =>
          Effect.gen(function*() {
            handlerInvocations += 1
            captured.push(yield* Format)
          })).pipe(
            Command.withGlobalFlags([VerboseAction, Format])
          )

        const runCommand = Command.runWith(command, {
          version: "1.0.0"
        })

        yield* runCommand(["--format", "json"])
        yield* runCommand(["--verbose", "--format", "yaml"])

        Assert.equals(captured, ["json"])
        Assert.equals(actions, [true])
        Assert.strictEquals(handlerInvocations, 1)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should reject explicit values for canonical negated global flags", () =>
      Effect.gen(function*() {
        let handlerInvoked = false
        const Verbose = GlobalFlag.Setting("verbose")({
          flag: Flag.Boolean("verbose")
        })

        const command = Command.make("deploy", {}, () =>
          Effect.sync(() => {
            handlerInvoked = true
          })).pipe(
            Command.withGlobalFlags([Verbose])
          )

        const runCommand = Command.runWith(command, {
          version: "1.0.0"
        })

        yield* runCommand(["--no-verbose", "false"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        Assert.isFalse(handlerInvoked)

        const stderr = yield* TestConsole.errorLines
        Assert.isTrue(stderr.join("\n").includes("use --no-verbose by itself to set --verbose to false"))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should expose setting global flags in Command.provide APIs", () =>
      Effect.gen(function*() {
        const Region = GlobalFlag.Setting("region")({
          flag: Flag.String("region").pipe(Flag.optional)
        })
        const RegionFromProvide = Context.Service<never, Option.Option<string>>(
          "effect/test/unstable/cli/RegionFromProvide"
        )
        const capturedFromProvide: Array<Option.Option<string>> = []
        const capturedFromProvideEffect: Array<Option.Option<string>> = []

        const command = Command.make("deploy", {}, () =>
          Effect.gen(function*() {
            capturedFromProvide.push(yield* RegionFromProvide)
          })).pipe(
            Command.provide(() =>
              Layer.effect(
                RegionFromProvide,
                Effect.gen(function*() {
                  return yield* Region
                })
              )
            ),
            Command.provideEffectDiscard(() =>
              Effect.gen(function*() {
                capturedFromProvideEffect.push(yield* Region)
              })
            ),
            Command.withGlobalFlags([Region])
          )

        const runCommand = Command.runWith(command, {
          version: "1.0.0"
        })

        yield* runCommand(["--region", "eu-west-1"])

        Assert.equals(capturedFromProvide, [Option.some("eu-west-1")])
        Assert.equals(capturedFromProvideEffect, [Option.some("eu-west-1")])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should reject global flags that are out of scope for selected subcommand", () =>
      Effect.gen(function*() {
        const Region = GlobalFlag.Setting("region")({
          flag: Flag.String("region").pipe(Flag.withDefault("us-east-1"))
        })
        let dbInvoked = false
        let deployInvoked = false

        const deploy = Command.make("deploy", {}, () =>
          Effect.sync(() => {
            deployInvoked = true
          })).pipe(
            Command.withGlobalFlags([Region])
          )

        const db = Command.make("db", {}, () =>
          Effect.sync(() => {
            dbInvoked = true
          }))

        const root = Command.make("app", {}).pipe(Command.withSubcommands([deploy, db]))

        const runCommand = Command.runWith(root, {
          version: "1.0.0"
        })

        yield* runCommand(["db", "--region", "eu-west-1"]).pipe(
          Effect.ignore
        )

        const stderr = yield* TestConsole.errorLines
        Assert.isTrue(
          stderr.some((line) => String(line).includes("--region")),
          "expected CLI to report out-of-scope global flag"
        )
        Assert.isFalse(dbInvoked)
        Assert.isFalse(deployInvoked)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should show only path-active global flags in subcommand help", () =>
      Effect.gen(function*() {
        const Region = GlobalFlag.Setting("region")({
          flag: Flag.String("region").pipe(Flag.withDefault("us-east-1"))
        })

        const deploy = Command.make("deploy", {}, () => Effect.void).pipe(
          Command.withGlobalFlags([Region])
        )
        const db = Command.make("db", {}, () => Effect.void)
        const root = Command.make("app", {}).pipe(Command.withSubcommands([deploy, db]))

        const runCommand = Command.runWith(root, {
          version: "1.0.0"
        })

        yield* runCommand(["deploy", "--help"])
        const deployHelp = yield* TestConsole.logLines
        Assert.isTrue(deployHelp.some((line) => String(line).includes("--region")))

        yield* runCommand(["db", "--help"])
        const dbHelp = yield* TestConsole.logLines
        const dbSection = dbHelp.slice(deployHelp.length)
        Assert.isFalse(dbSection.some((line) => String(line).includes("--region")))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should fail for malformed key=value flags", () =>
      Effect.gen(function*() {
        let invoked = false

        const command = Command.make("env", {
          env: Flag.KeyValuePair("env")
        }, () =>
          Effect.sync(() => {
            invoked = true
          }))

        const runCommand = Command.runWith(command, {
          version: "1.0.0"
        })

        yield* runCommand([
          "--env",
          "invalid"
        ]).pipe(Effect.ignore)

        const stderr = yield* TestConsole.errorLines
        Assert.isTrue(
          stderr.some((line) => String(line).includes("Invalid key=value format")),
          "expected CLI to report invalid key=value format"
        )

        Assert.isFalse(invoked)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should handle parsing errors from run", () =>
      Effect.gen(function*() {
        const runCommand = Command.runWith(Cli.ComprehensiveCli, {
          version: "1.0.0"
        })

        yield* runCommand(["invalid-command"]).pipe(Effect.ignore)

        // Check that help text was shown to stdout
        const stdout = yield* TestConsole.logLines
        Assert.isTrue(stdout.some((line) => String(line).includes("DESCRIPTION")))
        Assert.isTrue(stdout.some((line) => String(line).includes("comprehensive CLI tool")))

        // Check that error was shown to stderr
        const stderr = yield* TestConsole.errorLines
        Assert.isTrue(stderr.some((line) => String(line).includes("ERROR")))
        Assert.isTrue(stderr.some((line) => String(line).includes("Unknown subcommand")))
        Assert.isTrue(stderr.some((line) => String(line).includes("invalid-command")))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should route built-in output through the configured presenter", () =>
      Effect.gen(function*() {
        const events: Array<string> = []
        const PresenterLayer = CliOutput.layerPresenter({
          present: (event) =>
            Effect.sync(() => {
              events.push(event._tag === "Help" ? `Help(${event.reason})` : event._tag)
            })
        })
        const run = Command.runWith(Command.make("greet", { name: Flag.String("name") }), { version: "1.0.0" })
        const runEmpty = Command.runWith(Command.make("empty"), { version: "1.0.0" })

        yield* Effect.gen(function*() {
          yield* run(["--help"])
          yield* run(["--version"])
          yield* Effect.flip(run([]))
          yield* Effect.flip(runEmpty([]))
        }).pipe(Effect.provide(PresenterLayer))

        Assert.equals(events, ["Help(Requested)", "Version", "InvalidInvocation", "Help(Implicit)"])
        Assert.equals(yield* TestConsole.logLines, [])
        Assert.equals(yield* TestConsole.errorLines, [])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should show help for invalid global flag values", () =>
      Effect.gen(function*() {
        const Region = GlobalFlag.Setting("region")({
          flag: Flag.Literals("region", ["us", "eu"]).pipe(Flag.withDefault("us"))
        })
        const deploy = Command.make("deploy").pipe(Command.withGlobalFlags([Region]))
        const runCommand = Command.runWith(Command.make("app").pipe(Command.withSubcommands([deploy])), {
          version: "1.0.0"
        })

        for (const flag of ["completions", "log-level", "region"]) {
          const error = yield* Effect.flip(runCommand(["deploy", `--${flag}`, "bad"]))
          Assert.instanceOf(error, CliError.ShowHelp)
          Assert.equals(error.commandPath, ["app", "deploy"])
          Assert.instanceOf(error.errors[0], CliError.InvalidValue)
        }
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should propagate handler errors from run", () =>
      Effect.gen(function*() {
        const result = yield* Effect.flip(Cli.run(["test-failing", "--input", "test"]))
        Assert.strictEquals(result, "Handler error")
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should render and rethrow UserError handler failures without help", () =>
      Effect.gen(function*() {
        const failure = new CliError.UserError({
          cause: new Error("internal details"),
          userMessage: "Deployment failed"
        })
        const command = Command.make("deploy", {}, () => failure)

        const error = yield* Effect.flip(Command.runWith(command, { version: "1.0.0" })([]))

        Assert.strictEquals(error, failure)
        Assert.isFalse(Runtime.getErrorReported(error))
        const stderr = yield* TestConsole.errorLines
        Assert.strictEquals(stderr.length, 1)
        Assert.strictEquals(String(stderr[0]), "\nERROR\n  Deployment failed")
        Assert.strictEquals((yield* TestConsole.logLines).length, 0)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should render tagged handler failures with a userMessage and rethrow the original error", () =>
      Effect.gen(function*() {
        class Occupied extends Schema.TaggedError<Occupied>()("Occupied", {
          path: Schema.String
        }) {
          override get [CliError.userMessage]() {
            return `${this.path} already exists. Re-run with --force to replace it.`
          }
        }

        const failure = new Occupied({ path: "config.yaml" })
        const command = Command.make("deploy", {}, () => failure)

        const error = yield* Effect.flip(Command.runWith(command, { version: "1.0.0" })([]))

        Assert.strictEquals(error, failure)
        Assert.isFalse(Runtime.getErrorReported(error))
        const stderr = yield* TestConsole.errorLines
        Assert.strictEquals(stderr.length, 1)
        Assert.strictEquals(
          String(stderr[0]),
          "\nERROR\n  config.yaml already exists. Re-run with --force to replace it."
        )
        Assert.strictEquals((yield* TestConsole.logLines).length, 0)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should render UserError handler failures with the installed formatter", () =>
      Effect.gen(function*() {
        const formatter: CliOutput.Formatter = {
          ...CliOutput.defaultFormatter({ colors: false }),
          formatError: (error) => `CUSTOM ERROR: ${error.message}`
        }
        const failure = new CliError.UserError({ cause: "Deployment failed" })
        const command = Command.make("deploy", {}, () => failure)

        yield* Command.runWith(command, { version: "1.0.0" })([]).pipe(
          Effect.flip,
          Effect.provide(TestLayerWithoutFormatter),
          Effect.provideService(CliOutput.Formatter, formatter)
        )

        Assert.equals(yield* TestConsole.errorLines, ["CUSTOM ERROR: Deployment failed"])
      }))

    it.effect("should color built-in output from TerminalCapabilities", () =>
      Effect.gen(function*() {
        const capabilities = { canColor: true, canAnimate: false, canPrompt: false }
        const run = Command.runWith(Command.make("tool"), { version: "1.2.3" })(["--version"])

        yield* run.pipe(Effect.provideService(TerminalCapabilities.TerminalCapabilities, capabilities))
        yield* run.pipe(
          Effect.provideService(TerminalCapabilities.TerminalCapabilities, capabilities),
          Effect.provideService(CliOutput.Formatter, CliOutput.defaultFormatter({ colors: false }))
        )

        const [colored, custom] = yield* TestConsole.logLines
        Assert.includes(String(colored), "\x1b[1mtool")
        Assert.strictEquals(String(custom), "tool v1.2.3")
      }).pipe(Effect.provide(TestLayerWithoutFormatter)))

    it.effect("should render UserError once when running wizard-generated arguments", () =>
      Effect.gen(function*() {
        const failure = new CliError.UserError({ cause: "Deployment failed" })
        const command = Command.make("deploy", {}, () => failure)

        yield* TestTerminal.inputKey("enter")
        const error = yield* Command.runWith(command, { version: "1.0.0" })(["--wizard"]).pipe(Effect.flip)

        Assert.strictEquals(error, failure)
        Assert.equals(yield* TestConsole.errorLines, ["\nERROR\n  Deployment failed"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should render UserError argument failures with command help", () =>
      Effect.gen(function*() {
        const command = Command.make("deploy", {
          target: Argument.String("target").pipe(
            Argument.mapEffect(() =>
              Effect.fail(
                new CliError.UserError({
                  cause: "Invalid deployment target"
                })
              )
            )
          )
        })

        const error = yield* Effect.flip(Command.runWith(command, { version: "1.0.0" })(["invalid"]))

        Assert.instanceOf(error, CliError.ShowHelp)
        Assert.includes((yield* TestConsole.errorLines).join("\n"), "Invalid deployment target")
        Assert.includes((yield* TestConsole.logLines).join("\n"), "USAGE")
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should suppress automatic error rendering", () =>
      Effect.gen(function*() {
        const userError = new CliError.UserError({ cause: "Deployment failed" })
        const command = Command.make("deploy", {}, () => userError)
        const config = { version: "1.0.0", renderErrors: false } as const

        const handlerFailure = yield* Effect.flip(Command.runWith(command, config)([]))
        const parseFailure = yield* Effect.flip(Command.runWith(command, config)(["--unknown"]))

        Assert.strictEquals(handlerFailure, userError)
        Assert.isTrue(Runtime.getErrorReported(handlerFailure))
        Assert.strictEquals(Runtime.getErrorExitCode(handlerFailure), 1)
        Assert.instanceOf(parseFailure, CliError.ShowHelp)
        Assert.strictEquals(Runtime.getErrorExitCode(parseFailure), 2)
        Assert.strictEquals((yield* TestConsole.errorLines).length, 0)
        Assert.includes((yield* TestConsole.logLines).join("\n"), "USAGE")
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should still render help when automatic error rendering is disabled", () =>
      Effect.gen(function*() {
        const child = Command.make("child")
        const command = Command.make("app").pipe(Command.withSubcommands([child]))

        const error = yield* Effect.flip(
          Command.runWith(command, { version: "1.0.0", renderErrors: false })([])
        )

        Assert.instanceOf(error, CliError.ShowHelp)
        Assert.strictEquals(error.errors.length, 0)
        Assert.strictEquals(Runtime.getErrorExitCode(error), 0)
        Assert.includes((yield* TestConsole.logLines).join("\n"), "USAGE")
        Assert.strictEquals((yield* TestConsole.errorLines).length, 0)
      }).pipe(Effect.provide(TestLayer)))
  })

  describe("validate", () => {
    it.effect("rejects the parsed input with help before the handler runs", () =>
      Effect.gen(function*() {
        const handled: Array<{ readonly useApi: boolean; readonly useDocker: boolean }> = []
        const command = Command.make("download", {
          useApi: Flag.Boolean("use-api").pipe(Flag.withDefault(false)),
          useDocker: Flag.Boolean("use-docker").pipe(Flag.withDefault(false))
        }, (input) =>
          Effect.sync(() => {
            handled.push(input)
          })).pipe(
            Command.validate((input) =>
              input.useApi && input.useDocker
                ? Effect.fail(
                  new CliError.ValidationError({ message: "--use-api and --use-docker are mutually exclusive" })
                )
                : Effect.void
            )
          )
        const run = Command.runWith(command, { version: "1.0.0" })

        yield* run(["--use-api"])
        const error = yield* Effect.flip(run(["--use-api", "--use-docker"]))

        Assert.equals(handled, [{ useApi: true, useDocker: false }])
        Assert.instanceOf(error, CliError.ShowHelp)
        Assert.strictEquals(error.errors.length, 1)
        Assert.instanceOf(error.errors[0], CliError.ValidationError)
        Assert.includes(
          (yield* TestConsole.errorLines).join("\n"),
          "--use-api and --use-docker are mutually exclusive"
        )
        Assert.includes((yield* TestConsole.logLines).join("\n"), "USAGE")
      }).pipe(Effect.provide(TestLayer)))

    it.effect("keeps validators through withHandler and stops at the first failure", () =>
      Effect.gen(function*() {
        const calls: Array<string> = []
        const command = Command.make("download", {
          useDocker: Flag.Boolean("use-docker").pipe(Flag.withDefault(false))
        }).pipe(
          Command.validate(({ useDocker }) =>
            Effect.suspend(() => {
              calls.push("first")
              return useDocker ? Effect.fail(new CliError.ValidationError({ message: "no docker" })) : Effect.void
            })
          ),
          Command.validate(() =>
            Effect.sync(() => {
              calls.push("second")
            })
          ),
          Command.withHandler(() =>
            Effect.sync(() => {
              calls.push("handler")
            })
          )
        )
        const run = Command.runWith(command, { version: "1.0.0" })

        yield* run([])
        const error = yield* Effect.flip(run(["--use-docker"]))

        Assert.equals(calls, ["first", "second", "handler", "first"])
        Assert.instanceOf(error, CliError.ShowHelp)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("sees only the input that exists where it is applied in the pipeline", () =>
      Effect.gen(function*() {
        const seen: Array<[string, ReadonlyArray<string>]> = []
        const record = (label: string) => <A extends object>(input: A) =>
          Effect.sync(() => {
            seen.push([label, Object.keys(input).sort()])
          })
        const child = Command.make("deploy", {}, () => Effect.void)
        const root = Command.make("tool", {
          dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false))
        }, () => Effect.void).pipe(
          Command.validate(record("before shared flags")),
          Command.withSharedFlags({ useApi: Flag.Boolean("use-api").pipe(Flag.withDefault(false)) }),
          Command.validate(record("before subcommands")),
          Command.withSubcommands([child]),
          Command.validate(record("after subcommands"))
        )
        const run = Command.runWith(root, { version: "1.0.0" })

        yield* run(["--use-api"])
        const leaf = seen.splice(0)
        yield* run(["--use-api", "deploy"])

        Assert.equals(leaf, [
          ["before shared flags", ["dryRun"]],
          ["before subcommands", ["dryRun", "useApi"]],
          ["after subcommands", ["dryRun", "useApi"]]
        ])
        Assert.equals(seen, [["after subcommands", ["useApi"]]])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("passes domain errors through like handler failures, without help", () =>
      Effect.gen(function*() {
        class Conflict extends Schema.TaggedError<Conflict>()("Conflict", {
          flags: Schema.Array(Schema.String)
        }) {
          override get [CliError.userMessage]() {
            return `${this.flags.join(" and ")} are mutually exclusive`
          }
        }
        // A fresh instance per run, because rendering marks the error as reported
        let raised: Conflict | undefined
        const command = Command.make("download", {
          useApi: Flag.Boolean("use-api").pipe(Flag.withDefault(false)),
          useDocker: Flag.Boolean("use-docker").pipe(Flag.withDefault(false))
        }, () => Effect.void).pipe(
          Command.validate(({ useApi, useDocker }) =>
            useApi && useDocker
              ? Effect.suspend(() => Effect.fail(raised = new Conflict({ flags: ["--use-api", "--use-docker"] })))
              : Effect.void
          )
        )

        const rendered = yield* Effect.flip(
          Command.runWith(command, { version: "1.0.0" })(["--use-api", "--use-docker"])
        )
        Assert.strictEquals(rendered, raised)
        Assert.isFalse(Runtime.getErrorReported(rendered))
        Assert.equals(yield* TestConsole.errorLines, [
          "\nERROR\n  --use-api and --use-docker are mutually exclusive"
        ])
        Assert.strictEquals((yield* TestConsole.logLines).length, 0)

        const silent = yield* Effect.flip(
          Command.runWith(command, { version: "1.0.0", renderErrors: false })(["--use-api", "--use-docker"])
        )
        Assert.strictEquals(silent, raised)
        Assert.isTrue(Runtime.getErrorReported(silent))
        Assert.strictEquals((yield* TestConsole.errorLines).length, 1)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("fails a subcommand run with a parent's domain error, rendering nothing without userMessage", () =>
      Effect.gen(function*() {
        class LinkedAndLocal extends Schema.TaggedError<LinkedAndLocal>()("LinkedAndLocal", {}) {}
        const handled: Array<string> = []
        const push = Command.make("push", {}, () =>
          Effect.sync(() => {
            handled.push("push")
          }))
        const db = Command.make("db").pipe(
          Command.withSharedFlags({
            linked: Flag.Boolean("linked").pipe(Flag.withDefault(false)),
            local: Flag.Boolean("local").pipe(Flag.withDefault(false))
          }),
          Command.withSubcommands([push]),
          Command.validate(({ linked, local }) => linked && local ? Effect.fail(new LinkedAndLocal()) : Effect.void)
        )

        const error = yield* Effect.flip(Command.runWith(db, { version: "1.0.0" })(["--linked", "--local", "push"]))

        Assert.instanceOf(error, LinkedAndLocal)
        Assert.isTrue(Runtime.getErrorReported(error))
        Assert.equals(handled, [])
        Assert.strictEquals((yield* TestConsole.errorLines).length, 0)
        Assert.strictEquals((yield* TestConsole.logLines).length, 0)
      }).pipe(Effect.provide(TestLayer)))
  })

  describe("withSubcommands", () => {
    it("preserves unlisted metadata when adding subcommands", () => {
      const withChild = Command.make("internal").pipe(
        Command.unlisted,
        Command.withSubcommands([Command.make("child")])
      )

      Assert.isTrue(withChild.unlisted)
    })

    it("preserves unlisted metadata when adding shared flags", () => {
      const withShared = Command.make("internal").pipe(
        Command.unlisted,
        Command.withSharedFlags({ verbose: Flag.Boolean("verbose") })
      )

      Assert.isTrue(withShared.unlisted)
    })

    it.effect("should execute parent handler when no subcommand provided", () =>
      Effect.gen(function*() {
        const command = "git"

        yield* Cli.run([command, "--verbose"])

        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 1)
        Assert.equals(actions[0], { command, details: { verbose: true } })
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should execute subcommand when provided", () =>
      Effect.gen(function*() {
        const command = ["git", "clone"]
        const repository = "myrepo"
        const branch = "develop"

        yield* Cli.run([...command, repository, "--branch", branch])

        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 1)
        Assert.equals(actions[0], {
          command: command.join(" "),
          details: { repository, branch }
        })
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should execute subcommand when provided by alias", () =>
      Effect.gen(function*() {
        const executed: Array<string> = []

        const plan = Command.make("plan", {}, () => Effect.sync(() => executed.push("plan"))).pipe(
          Command.withAlias("p")
        )
        const root = Command.make("tool").pipe(Command.withSubcommands([plan]))
        const runRoot = Command.runWith(root, { version: "1.0.0" })

        yield* runRoot(["p"])

        Assert.equals(executed, ["plan"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should accept grouped and ungrouped subcommands", () =>
      Effect.gen(function*() {
        const executed: Array<string> = []

        const root = Command.make("tool")
        const login = Command.make("login", {}, () => Effect.sync(() => executed.push("login")))
        const logout = Command.make("logout", {}, () => Effect.sync(() => executed.push("logout")))
        const status = Command.make("status", {}, () => Effect.sync(() => executed.push("status")))

        const cli = root.pipe(Command.withSubcommands([
          {
            group: "Auth commands",
            commands: [login, logout]
          },
          status
        ]))

        const runCli = Command.runWith(cli, { version: "1.0.0" })

        yield* runCli(["login"])
        yield* runCli(["status"])

        Assert.equals(executed, ["login", "status"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should handle multiple subcommands correctly", () =>
      Effect.gen(function*() {
        yield* Cli.run(["git", "clone", "repo1"])
        yield* Cli.run(["git", "add", "file1", "--update"])
        yield* Cli.run(["git", "status", "--short"])

        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 3)
        Assert.equals(actions[0], {
          command: "git clone",
          details: { repository: "repo1", branch: "main" }
        })
        Assert.equals(actions[1], {
          command: "git add",
          details: { files: "file1", update: true }
        })
        Assert.equals(actions[2], {
          command: "git status",
          details: { short: true }
        })
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should handle nested config structures in subcommands", () =>
      Effect.gen(function*() {
        const service = "api-service"
        const environment = "production"
        const dbHost = "localhost"
        const dbPort = 5432

        yield* Cli.run([
          "app",
          "--env",
          "prod",
          "deploy",
          service,
          environment,
          "--db-host",
          dbHost,
          "--db-port",
          dbPort.toString(),
          "--dry-run"
        ])

        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 1)
        Assert.equals(actions[0], {
          command: "deploy",
          details: {
            service,
            environment,
            database: { host: dbHost, port: dbPort },
            dryRun: true
          }
        })
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should execute parent handler with options when no subcommand provided", () =>
      Effect.gen(function*() {
        // Use git command with only --verbose flag (git doesn't have an "unknown" option)
        // This will execute the parent git handler instead of trying to match subcommands
        yield* Cli.run(["git", "--verbose"])

        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 1)
        Assert.equals(actions[0], {
          command: "git",
          details: { verbose: true }
        })
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should provide shared parent context to subcommands", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []

        const parent = Command.make("parent").pipe(
          Command.withSharedFlags({
            verbose: Flag.Boolean("verbose"),
            config: Flag.String("config")
          })
        )

        // Create subcommand that accesses parent context
        const child = Command.make("child", { action: Flag.String("action") }, (config) =>
          Effect.gen(function*() {
            const parentConfig = yield* parent
            messages.push(`child: parent.verbose=${parentConfig.verbose}`)
            messages.push(`child: parent.config=${parentConfig.config}`)
            messages.push(`child: action=${config.action}`)
          }))

        const combined = parent.pipe(Command.withSubcommands([child]))

        const runCommand = Command.runWith(combined, {
          version: "1.0.0"
        })

        yield* runCommand([
          "--verbose",
          "--config",
          "prod.json",
          "child",
          "--action",
          "deploy"
        ])

        Assert.equals(messages, [
          "child: parent.verbose=true",
          "child: parent.config=prod.json",
          "child: action=deploy"
        ])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should accept shared parent flags before or after a subcommand (npm-style)", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []

        const root = Command.make("npm").pipe(
          Command.withSharedFlags({
            global: Flag.Boolean("global")
          })
        )

        const install = Command.make("install", {
          pkg: Flag.String("pkg")
        }, (config) =>
          Effect.gen(function*() {
            const parentConfig = yield* root
            messages.push(`install: global=${parentConfig.global}, pkg=${config.pkg}`)
          }))

        const npm = root.pipe(Command.withSubcommands([install]))

        const runNpm = Command.runWith(npm, { version: "1.0.0" })

        yield* runNpm(["--global", "install", "--pkg", "cowsay"])
        yield* runNpm(["install", "--pkg", "cowsay", "--global"])

        Assert.equals(messages, [
          "install: global=true, pkg=cowsay",
          "install: global=true, pkg=cowsay"
        ])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should parse shared flags for parent handlers", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []

        const root = Command.make("tool", {
          workspace: Flag.String("workspace")
        }).pipe(
          Command.withSharedFlags({
            model: Flag.String("model")
          }),
          Command.withHandler((config) =>
            Effect.sync(() => {
              messages.push(`root: workspace=${config.workspace}, model=${config.model}`)
            })
          )
        )

        const runRoot = Command.runWith(root, { version: "1.0.0" })
        yield* runRoot(["--workspace", "docs", "--model", "gpt-4o"])

        Assert.equals(messages, ["root: workspace=docs, model=gpt-4o"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should allow child flags to reuse parent local flag names", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []

        const root = Command.make("tool", {
          model: Flag.String("model")
        }).pipe(
          Command.withSharedFlags({
            workspace: Flag.String("workspace")
          })
        )

        const chat = Command.make("chat", {
          model: Flag.String("model")
        }, (config) =>
          Effect.gen(function*() {
            const parent = yield* root
            messages.push(`chat: workspace=${parent.workspace}, model=${config.model}`)
          }))

        const cli = root.pipe(Command.withSubcommands([chat]))
        const runCli = Command.runWith(cli, { version: "1.0.0" })

        yield* runCli(["--workspace", "docs", "chat", "--model", "gpt-4o-mini"])

        Assert.equals(messages, ["chat: workspace=docs, model=gpt-4o-mini"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should reject parent local flags on subcommand paths", () =>
      Effect.gen(function*() {
        const root = Command.make("tool", {
          model: Flag.String("model")
        }).pipe(
          Command.withSharedFlags({
            workspace: Flag.String("workspace")
          })
        )

        const chat = Command.make("chat", {
          topic: Flag.String("topic")
        })

        const cli = root.pipe(Command.withSubcommands([chat]))
        const runCli = Command.runWith(cli, { version: "1.0.0" })

        yield* runCli(["--workspace", "docs", "--model", "gpt-4o", "chat", "--topic", "bugs"]).pipe(
          Effect.catchTag("ShowHelp", () => Effect.void)
        )

        const stderr = yield* TestConsole.errorLines
        const text = stderr.join("\n")
        Assert.isTrue(text.includes("Unrecognized flag: --model in command tool chat"))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should allow direct accessing parent config in subcommands", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []

        const root = Command.make("npm").pipe(
          Command.withSharedFlags({
            global: Flag.Boolean("global")
          })
        )

        const install = Command.make("install", {
          pkg: Flag.String("pkg")
        }, (config) =>
          Effect.gen(function*() {
            const parentConfig = yield* root
            messages.push(`install: global=${parentConfig.global}, pkg=${config.pkg}`)
          }))

        const npm = root.pipe(Command.withSubcommands([install]))

        const runNpm = Command.runWith(npm, { version: "1.0.0" })
        yield* runNpm(["--global", "install", "--pkg", "effect"])

        Assert.equals(messages, [
          "install: global=true, pkg=effect"
        ])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should handle nested subcommands with context sharing", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []

        const root = Command.make("app").pipe(
          Command.withSharedFlags({
            env: Flag.String("env")
          }),
          Command.withHandler((config) =>
            Effect.gen(function*() {
              messages.push(`root: env=${config.env}`)
            })
          )
        )

        const service = Command.make("service").pipe(
          Command.withSharedFlags({
            name: Flag.String("name")
          }),
          Command.withHandler((config) =>
            Effect.gen(function*() {
              const rootConfig = yield* root
              messages.push(`service: root.env=${rootConfig.env}`)
              messages.push(`service: name=${config.name}`)
            })
          )
        )

        const deploy = Command.make("deploy", {
          targetVersion: Flag.String("target-version")
        }, (config) =>
          Effect.gen(function*() {
            const rootConfig = yield* root
            const serviceConfig = yield* service
            messages.push(`deploy: root.env=${rootConfig.env}`)
            messages.push(`deploy: service.name=${serviceConfig.name}`)
            messages.push(`deploy: target-version=${config.targetVersion}`)
          }))

        const serviceWithDeploy = service.pipe(
          Command.withSubcommands([deploy])
        )

        const appWithService = root.pipe(
          Command.withSubcommands([serviceWithDeploy])
        )

        const runCommand = Command.runWith(appWithService, { version: "1.0.0" })
        yield* runCommand([
          "--env",
          "production",
          "service",
          "--name",
          "api",
          "deploy",
          "--target-version",
          "1.0.0"
        ])

        Assert.equals(messages, [
          "deploy: root.env=production",
          "deploy: service.name=api",
          "deploy: target-version=1.0.0"
        ])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should handle boolean shared flags before subcommands", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []

        const parent = Command.make("app").pipe(
          Command.withSharedFlags({
            verbose: Flag.Boolean("verbose"),
            config: Flag.String("config")
          }),
          Command.withHandler((config) =>
            Effect.gen(function*() {
              messages.push(`parent: verbose=${config.verbose}, config=${config.config}`)
            })
          )
        )

        const deploy = Command.make("deploy", {
          targetVersion: Flag.String("target-version")
        }, (config) =>
          Effect.gen(function*() {
            const parentConfig = yield* parent
            messages.push(`deploy: parent.verbose=${parentConfig.verbose}`)
            messages.push(`deploy: target-version=${config.targetVersion}`)
          }))

        const combined = parent.pipe(
          Command.withSubcommands([deploy])
        )

        const runCommand = Command.runWith(combined, { version: "1.0.0" })
        yield* runCommand([
          "--config",
          "prod.json",
          "--verbose",
          "deploy",
          "--target-version",
          "1.0.0"
        ])

        Assert.equals(messages, [
          "deploy: parent.verbose=true",
          "deploy: target-version=1.0.0"
        ])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should merge stacked withSharedFlags calls", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []

        const root = Command.make("tool", {
          dryRun: Flag.Boolean("dry-run")
        }).pipe(
          Command.withSharedFlags({
            verbose: Flag.Boolean("verbose")
          }),
          Command.withSharedFlags({
            format: Flag.String("format")
          })
        )

        const child = Command.make("run", {}, () =>
          Effect.gen(function*() {
            const parent = yield* root
            messages.push(`verbose=${parent.verbose}, format=${parent.format}`)
          }))

        const cli = root.pipe(Command.withSubcommands([child]))
        const runCli = Command.runWith(cli, { version: "1.0.0" })

        yield* runCli(["--verbose", "--format", "json", "run"])

        Assert.equals(messages, ["verbose=true, format=json"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should work with Command.provide when shared flags are present", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []

        const DbUrl = Context.Service<never, string>("effect/test/unstable/cli/DbUrl")

        const root = Command.make("app", {
          dryRun: Flag.Boolean("dry-run")
        }).pipe(
          Command.withSharedFlags({
            env: Flag.String("env")
          })
        )

        const deploy = Command.make("deploy", {}, () =>
          Effect.gen(function*() {
            const parent = yield* root
            const dbUrl = yield* DbUrl
            messages.push(`env=${parent.env}, db=${dbUrl}`)
          }))

        const cli = root.pipe(
          Command.withSubcommands([deploy]),
          Command.provideSync(DbUrl, (input) => `db://${input.env}.example.com`)
        )

        const runCli = Command.runWith(cli, { version: "1.0.0" })
        yield* runCli(["--env", "production", "deploy"])

        Assert.equals(messages, ["env=production, db=db://production.example.com"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should reject shared/child flag collisions when withSharedFlags is applied after withSubcommands", () =>
      Effect.sync(() => {
        const child = Command.make("run", {
          verbose: Flag.Boolean("verbose")
        })

        Assert.throws(() =>
          Command.make("tool").pipe(
            Command.withSubcommands([child]),
            Command.withSharedFlags({
              verbose: Flag.Boolean("verbose")
            })
          )
        )
      }))

    it.effect("should require withSharedFlags before withSubcommands for subcommand access", () =>
      Effect.gen(function*() {
        const messages: Array<string> = []

        // withSharedFlags BEFORE withSubcommands — correct ordering
        const root = Command.make("tool").pipe(
          Command.withSharedFlags({
            verbose: Flag.Boolean("verbose")
          })
        )

        const child = Command.make("run", {}, () =>
          Effect.gen(function*() {
            const parent = yield* root
            messages.push(`verbose=${parent.verbose}`)
          }))

        const cli = root.pipe(
          Command.withSubcommands([child])
        )

        const runCli = Command.runWith(cli, { version: "1.0.0" })
        yield* runCli(["--verbose", "run"])

        Assert.equals(messages, ["verbose=true"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should treat tokens after -- as operands (no subcommand or flags)", () =>
      Effect.gen(function*() {
        const captured: Array<ReadonlyArray<string>> = []
        let childInvoked = false

        const root = Command.make("tool", {
          rest: Argument.String("rest").pipe(Argument.variadic())
        }, (config) =>
          Effect.sync(() => {
            captured.push(config.rest)
          }))

        const child = Command.make("child", {
          value: Flag.String("value")
        }, () =>
          Effect.sync(() => {
            childInvoked = true
          }))

        const cli = root.pipe(Command.withSubcommands([child]))
        const runCli = Command.runWith(cli, { version: "1.0.0" })

        yield* runCli(["--", "child", "--value", "x"])

        Assert.isFalse(childInvoked)
        Assert.equals(captured, [["child", "--value", "x"]])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should pass trailing operands to the selected subcommand", () =>
      Effect.gen(function*() {
        const captured: Array<ReadonlyArray<string>> = []

        const child = Command.make("child", {
          values: Argument.String("value").pipe(Argument.variadic())
        }, ({ values }) => Effect.sync(() => captured.push(values)))

        const cli = Command.make("tool").pipe(Command.withSubcommands([child]))

        yield* Command.runWith(cli, { version: "1.0.0" })([
          "child",
          "--",
          "value",
          "--literal",
          "-x"
        ])

        Assert.equals(captured, [["value", "--literal", "-x"]])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should pass trailing operands through nested subcommands", () =>
      Effect.gen(function*() {
        const captured: Array<string> = []

        const child = Command.make("child", {
          value: Argument.String("value")
        }, ({ value }) => Effect.sync(() => captured.push(value)))
        const group = Command.make("group").pipe(Command.withSubcommands([child]))
        const cli = Command.make("tool").pipe(Command.withSubcommands([group]))

        yield* Command.runWith(cli, { version: "1.0.0" })(["group", "child", "--", "-literal"])

        Assert.equals(captured, ["-literal"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should allow no trailing operands after -- for a subcommand", () =>
      Effect.gen(function*() {
        let invoked = false

        const child = Command.make("child", {}, () =>
          Effect.sync(() => {
            invoked = true
          }))
        const cli = Command.make("tool").pipe(Command.withSubcommands([child]))

        yield* Command.runWith(cli, { version: "1.0.0" })(["child", "--"])

        Assert.isTrue(invoked)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should preserve trailing operands for a leaf command", () =>
      Effect.gen(function*() {
        const captured: Array<ReadonlyArray<string>> = []

        const command = Command.make("tool", {
          values: Argument.String("value").pipe(Argument.variadic())
        }, ({ values }) => Effect.sync(() => captured.push(values)))

        yield* Command.runWith(command, { version: "1.0.0" })(["--", "--literal", "-x"])

        Assert.equals(captured, [["--literal", "-x"]])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should preserve inherited flags around a subcommand with trailing operands", () =>
      Effect.gen(function*() {
        const captured: Array<{ before: boolean; after: boolean; value: string }> = []

        const root = Command.make("tool").pipe(
          Command.withSharedFlags({
            before: Flag.Boolean("before"),
            after: Flag.Boolean("after")
          })
        )
        const child = Command.make("child", {
          value: Argument.String("value")
        }, ({ value }) =>
          Effect.gen(function*() {
            const parent = yield* root
            captured.push({ before: parent.before, after: parent.after, value })
          }))
        const cli = root.pipe(Command.withSubcommands([child]))

        yield* Command.runWith(cli, { version: "1.0.0" })([
          "--before",
          "child",
          "--after",
          "--",
          "-literal"
        ])

        Assert.equals(captured, [{ before: true, after: true, value: "-literal" }])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should coerce boolean flags to false when given falsey literals", () =>
      Effect.gen(function*() {
        const captured: Array<boolean> = []

        const cmd = Command.make("tool", {
          verbose: Flag.Boolean("verbose")
        }, (config) => Effect.sync(() => captured.push(config.verbose)))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd(["--verbose", "false"])
        yield* runCmd(["--verbose", "0"])

        Assert.equals(captured, [false, false])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should parse required boolean flags when explicitly enabled or disabled", () =>
      Effect.gen(function*() {
        const captured: Array<boolean> = []

        const cmd = Command.make("tool", {
          verbose: Flag.Boolean("verbose")
        }, (config) => Effect.sync(() => captured.push(config.verbose)))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd(["--verbose"])
        yield* runCmd(["--no-verbose"])

        Assert.equals(captured, [true, false])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should support optional boolean flags and --no-<flag> negation", () =>
      Effect.gen(function*() {
        const captured: Array<Option.Option<boolean>> = []

        const cmd = Command.make("tool", {
          open: Flag.Boolean("open").pipe(Flag.optional)
        }, (config) => Effect.sync(() => captured.push(config.open)))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd([])
        yield* runCmd(["--open"])
        yield* runCmd(["--no-open"])

        Assert.equals(captured, [
          Option.none(),
          Option.some(true),
          Option.some(false)
        ])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should not accept --no-<flag> for boolean flags without negation", () =>
      Effect.gen(function*() {
        const captured: Array<boolean> = []

        const cmd = Command.make("tool", {
          unsafe: Flag.Boolean("unsafe").pipe(
            Flag.withDefault(false),
            Flag.withoutNegation
          )
        }, (config) => Effect.sync(() => captured.push(config.unsafe)))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd(["--unsafe"])
        yield* runCmd(["--no-unsafe"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        Assert.equals(captured, [true])

        const stderr = yield* TestConsole.errorLines
        Assert.isTrue(stderr.join("\n").includes("Unrecognized flag: --no-unsafe"))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should negate boolean flags through a custom negation name", () =>
      Effect.gen(function*() {
        const captured: Array<boolean> = []

        const cmd = Command.make("tool", {
          validate: Flag.Boolean("validate").pipe(
            Flag.withDefault(true),
            Flag.withNegation("skip-validate")
          )
        }, (config) => Effect.sync(() => captured.push(config.validate)))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd([])
        yield* runCmd(["--skip-validate"])
        yield* runCmd(["--no-validate"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        Assert.equals(captured, [true, false])

        const stderr = yield* TestConsole.errorLines
        Assert.isTrue(stderr.join("\n").includes("Unrecognized flag: --no-validate"))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should reject boolean flags that share a negation name", () =>
      Effect.gen(function*() {
        const run = (flags: Record<string, Flag.Flag<boolean>>) =>
          Effect.exit(Effect.suspend(() => Command.runWith(Command.make("tool", flags), { version: "1.0.0" })([])))

        const sharedCustom = yield* run({
          validate: Flag.Boolean("validate").pipe(Flag.withNegation("skip")),
          verify: Flag.Boolean("verify").pipe(Flag.withNegation("skip"))
        })
        const customMatchesDefault = yield* run({
          bar: Flag.Boolean("bar"),
          foo: Flag.Boolean("foo").pipe(Flag.withNegation("no-bar"))
        })

        Assert.isTrue(Exit.hasDies(sharedCustom))
        Assert.isTrue(Exit.hasDies(customMatchesDefault))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should resolve a disabled negation name to a conflicting alias", () =>
      Effect.gen(function*() {
        const captured: Array<readonly [boolean, boolean]> = []

        const cmd = Command.make("tool", {
          prompt: Flag.Boolean("prompt").pipe(
            Flag.withDefault(true),
            Flag.withoutNegation
          ),
          force: Flag.Boolean("force").pipe(
            Flag.withAlias("no-prompt"),
            Flag.withDefault(false)
          )
        }, (config) => Effect.sync(() => captured.push([config.prompt, config.force] as const)))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd(["--no-prompt"])

        Assert.equals(captured, [[true, true]])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should prefer canonical negation over conflicting aliases", () =>
      Effect.gen(function*() {
        const captured: Array<readonly [boolean, boolean]> = []

        const cmd = Command.make("tool", {
          prompt: Flag.Boolean("prompt"),
          force: Flag.Boolean("force").pipe(
            Flag.withAlias("no-prompt"),
            Flag.withDefault(false)
          )
        }, (config) => Effect.sync(() => captured.push([config.prompt, config.force] as const)))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd(["--no-prompt"])

        Assert.equals(captured, [[false, false]])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should reject explicit values for canonical negated flags", () =>
      Effect.gen(function*() {
        let invoked = false

        const cmd = Command.make("tool", {
          open: Flag.Boolean("open")
        }, () =>
          Effect.sync(() => {
            invoked = true
          }))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd(["--no-open", "false"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))
        yield* runCmd(["--no-open=true"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        Assert.isFalse(invoked)

        const stderr = yield* TestConsole.errorLines
        Assert.isTrue(stderr.join("\n").includes("use --no-open by itself to set --open to false"))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should not leak a negated flag literal into subcommand parsing", () =>
      Effect.gen(function*() {
        let parentInvoked = false
        let childInvoked = false

        const child = Command.make("child", {}, () =>
          Effect.sync(() => {
            childInvoked = true
          }))

        const root = Command.make("tool", {
          open: Flag.Boolean("open")
        }, () =>
          Effect.sync(() => {
            parentInvoked = true
          })).pipe(Command.withSubcommands([child]))

        const runCmd = Command.runWith(root, { version: "1.0.0" })

        yield* runCmd(["--no-open", "false", "child"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        Assert.isFalse(parentInvoked)
        Assert.isFalse(childInvoked)

        const stderr = yield* TestConsole.errorLines
        const output = stderr.join("\n")
        Assert.isTrue(output.includes("use --no-open by itself to set --open to false"))
        Assert.isFalse(output.includes("Unknown subcommand \"false\""))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should fail when a required flag value is missing", () =>
      Effect.gen(function*() {
        let invoked = false

        const cmd = Command.make("tool", {
          pkg: Flag.String("pkg")
        }, () =>
          Effect.sync(() => {
            invoked = true
          }))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd(["--pkg"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        Assert.isFalse(invoked)
        const stderr = yield* TestConsole.errorLines
        Assert.greaterThan(stderr.length, 0)
        Assert.isTrue(stderr.join("\n").includes("--pkg"))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should parse combined short flags including one that expects a value", () =>
      Effect.gen(function*() {
        const captured: Array<{ all: boolean; verbose: boolean; pkg: string }> = []

        const cmd = Command.make("tool", {
          all: Flag.Boolean("all").pipe(Flag.withAlias("a")),
          verbose: Flag.Boolean("verbose").pipe(Flag.withAlias("v")),
          pkg: Flag.String("pkg").pipe(Flag.withAlias("p"))
        }, (config) =>
          Effect.sync(() => {
            captured.push(config)
          }))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd(["-avp", "cowsay"])

        Assert.equals(captured, [{ all: true, verbose: true, pkg: "cowsay" }])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should honor -- while still applying parent flags", () =>
      Effect.gen(function*() {
        const captured: Array<{ global: boolean; rest: ReadonlyArray<string> }> = []

        const root = Command.make("tool", {
          global: Flag.Boolean("global"),
          rest: Argument.String("rest").pipe(Argument.variadic())
        }, (config) => Effect.sync(() => captured.push({ global: config.global, rest: config.rest })))

        const child = Command.make("child", {
          value: Flag.String("value")
        })

        const cli = root.pipe(Command.withSubcommands([child]))
        const runCli = Command.runWith(cli, { version: "1.0.0" })

        yield* runCli(["--global", "--", "child", "--value", "x"])

        Assert.equals(captured, [{ global: true, rest: ["child", "--value", "x"] }])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should report unknown flag even when subcommand is unknown", () =>
      Effect.gen(function*() {
        const root = Command.make("root", {})
        const known = Command.make("known", {})
        const cli = root.pipe(Command.withSubcommands([known]))
        const runCli = Command.runWith(cli, { version: "1.0.0" })

        yield* runCli(["--unknown", "bogus"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        const stderr = yield* TestConsole.errorLines
        const text = stderr.join("\n")
        Assert.isTrue(text.includes("Unrecognized flag: --unknown"))
        // Parser may also surface the unknown subcommand; ensure at least one error is emitted.
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should keep variadic argument order when options are interleaved", () =>
      Effect.gen(function*() {
        const captured: Array<{ files: ReadonlyArray<string>; verbose: boolean }> = []

        const cmd = Command.make("copy", {
          verbose: Flag.Boolean("verbose"),
          files: Argument.String("file").pipe(Argument.variadic())
        }, (config) => Effect.sync(() => captured.push({ files: config.files, verbose: config.verbose })))

        const runCmd = Command.runWith(cmd, { version: "1.0.0" })

        yield* runCmd(["a.txt", "b.txt", "--verbose", "c.txt"])

        Assert.equals(captured, [{ files: ["a.txt", "b.txt", "c.txt"], verbose: true }])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should support options before, after, or between operands (relaxed POSIX Syntax Guideline No. 9)", () =>
      Effect.gen(function*() {
        // Test both orderings work: POSIX (options before operands) and modern (mixed)

        // Test 1: POSIX style - options before operands
        yield* Cli.run([
          "copy",
          "--recursive",
          "--force",
          "src.txt",
          "dest.txt"
        ])

        // Test 2: Modern style - options after operands
        yield* Cli.run([
          "copy",
          "src.txt",
          "dest.txt",
          "--recursive",
          "--force"
        ])

        // Test 3: Mixed style - some options before, some after
        yield* Cli.run([
          "copy",
          "--recursive",
          "src.txt",
          "dest.txt",
          "--force"
        ])

        // Check all three commands worked
        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 3)

        for (let i = 0; i < 3; i++) {
          Assert.strictEquals(actions[i].command, "copy")
          Assert.strictEquals(actions[i].details.recursive, true)
          Assert.strictEquals(actions[i].details.force, true)
          Assert.strictEquals(actions[i].details.bufferSize, 64)
          // Source and destination will be resolved paths - just check they contain the filenames
          Assert.isTrue(String(actions[i].details.source).includes("src.txt"))
          Assert.isTrue(String(actions[i].details.destination).includes("dest.txt"))
        }
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should suggest similar subcommands for unknown subcommands", () =>
      Effect.gen(function*() {
        yield* Cli.run(["cpy"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        const errorOutput = yield* TestConsole.errorLines
        const errorText = errorOutput.join("\n")
        expect(errorText).toMatchInlineSnapshot(`
          "
          ERROR
            Unknown subcommand "cpy" for "mycli"

            Did you mean this?
              copy"
        `)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should suggest similar subcommands for nested unknown subcommands", () =>
      Effect.gen(function*() {
        yield* Cli.run(["admin", "usrs", "list"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        // Capture the error output
        const errorOutput = yield* TestConsole.errorLines
        const errorText = errorOutput.join("\n")
        expect(errorText).toMatchInlineSnapshot(`
          "
          ERROR
            Unknown subcommand "usrs" for "mycli admin"

            Did you mean this?
              users"
        `)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should suggest similar options for unrecognized options", () =>
      Effect.gen(function*() {
        yield* Cli.run(["--debugs", "copy", "src.txt", "dest.txt"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        const errorOutput = yield* TestConsole.errorLines
        const errorText = errorOutput.join("\n")
        expect(errorText).toMatchInlineSnapshot(`
          "
          ERROR
            Unrecognized flag: --debugs in command mycli

            Did you mean this?
              --debug"
        `)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should suggest similar short options for unrecognized short options", () =>
      Effect.gen(function*() {
        yield* Cli.run(["-u", "copy", "src.txt", "dest.txt"]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        const errorOutput = yield* TestConsole.errorLines
        const errorText = errorOutput.join("\n")
        expect(errorText).toMatchInlineSnapshot(`
          "
          ERROR
            Unrecognized flag: -u in command mycli

            Did you mean this?
              -d
              -c
              -q"
        `)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should print version and exit even with subcommands (global precedence)", () =>
      Effect.gen(function*() {
        // --version should work on a command with subcommands
        yield* Cli.run(["--version"])

        const output = yield* TestConsole.logLines
        const outputText = output.join("\n")
        Assert.includes(outputText, "1.0.0")
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should print version and exit when --version appears before subcommand", () =>
      Effect.gen(function*() {
        // --version should take precedence over subcommand
        yield* Cli.run(["--version", "copy", "src.txt", "dest.txt"])

        const output = yield* TestConsole.logLines
        const outputText = output.join("\n")
        Assert.includes(outputText, "1.0.0")

        // Subcommand should NOT have run
        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 0)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should let global flags before subcommands override non-shared parent locals", () =>
      Effect.gen(function*() {
        const captured: Array<boolean> = []
        let childInvoked = false
        const child = Command.make("child", {}, () =>
          Effect.sync(() => {
            childInvoked = true
          }))
        const command = Command.make("tool", {
          version: Flag.Boolean("version")
        }, (config) =>
          Effect.sync(() => {
            captured.push(config.version)
          })).pipe(Command.withSubcommands([child]))

        const runCommand = Command.runWith(command, { version: "1.0.0" })
        yield* runCommand(["--version", "child"])

        Assert.equals(captured, [])
        Assert.isFalse(childInvoked)

        const output = yield* TestConsole.logLines
        Assert.isTrue(output.some((line) => String(line).includes("1.0.0")))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should keep shared flags before subcommands over globals", () =>
      Effect.gen(function*() {
        const captured: Array<boolean> = []
        const root = Command.make("tool", {}, () => Effect.void).pipe(
          Command.withSharedFlags({
            version: Flag.Boolean("version")
          })
        )
        const child = Command.make("child", {}, () =>
          Effect.gen(function*() {
            const parent = yield* root
            captured.push(parent.version)
          }))
        const command = root.pipe(Command.withSubcommands([child]))

        const runCommand = Command.runWith(command, { version: "1.0.0" })
        yield* runCommand(["--version", "child"])

        Assert.equals(captured, [true])

        const output = yield* TestConsole.logLines
        Assert.isFalse(output.some((line) => String(line).includes("1.0.0")))

        yield* runCommand(["child", "--version"])

        Assert.equals(captured, [true, true])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should keep root local flags over globals when no subcommand is selected", () =>
      Effect.gen(function*() {
        const captured: Array<string> = []
        const child = Command.make("child", {}, () => Effect.void)
        const command = Command.make("tool", {
          version: Flag.String("version")
        }, (config) =>
          Effect.sync(() => {
            captured.push(config.version)
          })).pipe(Command.withSubcommands([child]))

        const runCommand = Command.runWith(command, { version: "1.0.0" })
        yield* runCommand(["--version", "canary"])

        Assert.equals(captured, ["canary"])

        const output = yield* TestConsole.logLines
        Assert.isFalse(output.some((line) => String(line).includes("1.0.0")))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should skip intervening local flag values before selecting subcommands", () =>
      Effect.gen(function*() {
        const captured: Array<{ name: string; version: boolean }> = []
        let childInvoked = false
        const child = Command.make("child", {}, () =>
          Effect.sync(() => {
            childInvoked = true
          }))
        const command = Command.make("tool", {
          name: Flag.String("name"),
          version: Flag.Boolean("version")
        }, (config) =>
          Effect.sync(() => {
            captured.push(config)
          })).pipe(Command.withSubcommands([child]))

        const runCommand = Command.runWith(command, { version: "1.0.0" })
        yield* runCommand(["--version", "--name", "child"])

        Assert.equals(captured, [{ name: "child", version: true }])
        Assert.isFalse(childInvoked)

        const output = yield* TestConsole.logLines
        Assert.isFalse(output.some((line) => String(line).includes("1.0.0")))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should stop looking for subcommands after the first positional argument", () =>
      Effect.gen(function*() {
        const captured: Array<{ files: ReadonlyArray<string>; version: boolean }> = []
        let childInvoked = false
        const child = Command.make("child", {}, () =>
          Effect.sync(() => {
            childInvoked = true
          }))
        const command = Command.make("tool", {
          files: Argument.String("file").pipe(Argument.variadic()),
          version: Flag.Boolean("version")
        }, (config) =>
          Effect.sync(() => {
            captured.push(config)
          })).pipe(Command.withSubcommands([child]))

        const runCommand = Command.runWith(command, { version: "1.0.0" })
        yield* runCommand(["--version", "file", "child"])

        Assert.equals(captured, [{ files: ["file", "child"], version: true }])
        Assert.isFalse(childInvoked)

        const output = yield* TestConsole.logLines
        Assert.isFalse(output.some((line) => String(line).includes("1.0.0")))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should still select subcommands after skipped flag values", () =>
      Effect.gen(function*() {
        const captured: Array<{ name: string; version: boolean }> = []
        let childInvoked = false
        const child = Command.make("child", {}, () =>
          Effect.sync(() => {
            childInvoked = true
          }))
        const command = Command.make("tool", {
          name: Flag.String("name"),
          version: Flag.Boolean("version")
        }, (config) =>
          Effect.sync(() => {
            captured.push(config)
          })).pipe(Command.withSubcommands([child]))

        const runCommand = Command.runWith(command, { version: "1.0.0" })
        yield* runCommand(["--version", "--name", "value", "child"])

        Assert.equals(captured, [])
        Assert.isFalse(childInvoked)

        const output = yield* TestConsole.logLines
        Assert.isTrue(output.some((line) => String(line).includes("1.0.0")))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should let local flags override global flags on the selected command", () =>
      Effect.gen(function*() {
        const captured: Array<string> = []
        const release = Command.make("release", {
          version: Flag.String("version")
        }, (config) =>
          Effect.sync(() => {
            captured.push(config.version)
          }))
        const packageCommand = Command.make("package").pipe(Command.withSubcommands([release]))
        const command = Command.make("tool").pipe(Command.withSubcommands([packageCommand]))

        const runCommand = Command.runWith(command, { version: "1.0.0" })
        yield* runCommand(["package", "release", "--version", "canary"])

        Assert.equals(captured, ["canary"])

        const output = yield* TestConsole.logLines
        Assert.isFalse(output.some((line) => String(line).includes("1.0.0")))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should let local short aliases override global short aliases on the selected command", () =>
      Effect.gen(function*() {
        const Output = GlobalFlag.Setting("output")({
          flag: Flag.Literals("output", ["pretty", "json", "yaml"] as const).pipe(
            Flag.withAlias("o"),
            Flag.withDefault("pretty")
          )
        })
        const captured: Array<"summary" | "json" | "csv"> = []
        const report = Command.make("report", {
          output: Flag.Literals("output", ["summary", "json", "csv"] as const).pipe(
            Flag.withAlias("o"),
            Flag.withDefault("summary")
          )
        }, (config) =>
          Effect.sync(() => {
            captured.push(config.output)
          }))
        const command = Command.make("tool").pipe(
          Command.withSubcommands([report]),
          Command.withGlobalFlags([Output])
        )

        const runCommand = Command.runWith(command, { version: "1.0.0" })
        yield* runCommand(["report", "-o", "csv"])

        Assert.equals(captured, ["csv"])
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should let local flags override scoped global flags from another command branch", () =>
      Effect.gen(function*() {
        const Region = GlobalFlag.Setting("region")({
          flag: Flag.Literals("region", ["us", "eu"] as const).pipe(Flag.withDefault("us"))
        })
        const captured: Array<string> = []
        let deployInvoked = false
        const deploy = Command.make("deploy", {}, () =>
          Effect.sync(() => {
            deployInvoked = true
          })).pipe(Command.withGlobalFlags([Region]))
        const status = Command.make("status", {
          region: Flag.String("region")
        }, (config) =>
          Effect.sync(() => {
            captured.push(config.region)
          }))
        const command = Command.make("app").pipe(Command.withSubcommands([deploy, status]))

        const runCommand = Command.runWith(command, { version: "1.0.0" })
        yield* runCommand(["status", "--region", "local"])

        Assert.equals(captured, ["local"])
        Assert.isFalse(deployInvoked)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should print help when invoked with no arguments", () =>
      Effect.gen(function*() {
        yield* Cli.run([]).pipe(Effect.catchTag("ShowHelp", () => Effect.void))

        // Check that help text was shown to stdout
        const stdout = yield* TestConsole.logLines
        Assert.isTrue(stdout.some((line) => String(line).includes("DESCRIPTION")))
        Assert.isTrue(stdout.some((line) => String(line).includes("comprehensive CLI tool")))

        // Handler should NOT have run
        const actions = yield* TestActions.getActions
        Assert.strictEquals(actions.length, 0)
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should use short descriptions in subcommand listings", () =>
      Effect.gen(function*() {
        const withShortDescription = Command.make("build").pipe(
          Command.withDescription("Build the project and all artifacts"),
          Command.withShortDescription("Build artifacts")
        )
        const withFallbackDescription = Command.make("test").pipe(
          Command.withDescription("Run the full test suite")
        )
        const root = Command.make("tool").pipe(
          Command.withSubcommands([withShortDescription, withFallbackDescription])
        )

        const runCommand = Command.runWith(root, { version: "1.0.0" })
        yield* runCommand(["--help"])

        const stdout = (yield* TestConsole.logLines).join("\n")
        Assert.isTrue(stdout.includes("Build artifacts"))
        Assert.isFalse(stdout.includes("Build the project and all artifacts"))
        Assert.isTrue(stdout.includes("Run the full test suite"))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should keep full description on the command help page", () =>
      Effect.gen(function*() {
        const child = Command.make("build").pipe(
          Command.withDescription("Build the project and all artifacts"),
          Command.withShortDescription("Build artifacts")
        )
        const root = Command.make("tool").pipe(Command.withSubcommands([child]))
        const runCommand = Command.runWith(root, { version: "1.0.0" })

        yield* runCommand(["build", "--help"])

        const stdout = (yield* TestConsole.logLines).join("\n")
        Assert.isTrue(stdout.includes("Build the project and all artifacts"))
      }).pipe(Effect.provide(TestLayer)))

    it.effect("should include short description metadata in HelpDoc subcommands", () =>
      Effect.gen(function*() {
        const child = Command.make("build").pipe(
          Command.withDescription("Build the project and all artifacts"),
          Command.withShortDescription("Build artifacts"),
          Command.withAlias("b")
        )
        const root = Command.make("tool").pipe(Command.withSubcommands([child]))

        const helpDoc = toImpl(root).buildHelpDoc(["tool"])
        const listed = helpDoc.subcommands?.[0]?.commands[0]

        Assert.strictEquals(listed?.alias, "b")
        Assert.strictEquals(listed?.shortDescription, "Build artifacts")
        Assert.strictEquals(listed?.description, "Build the project and all artifacts")
      }))
  })

  describe("withExamples", () => {
    it.effect("should expose examples in help docs", () =>
      Effect.gen(function*() {
        const command = Command.make("login").pipe(
          Command.withExamples([
            { command: "myapp login", description: "Log in with browser OAuth" },
            { command: "myapp login --token sbp_abc123", description: "Log in with a token" }
          ])
        )

        const helpDoc = toImpl(command).buildHelpDoc(["login"])

        Assert.equals(helpDoc.examples, [
          { command: "myapp login", description: "Log in with browser OAuth" },
          { command: "myapp login --token sbp_abc123", description: "Log in with a token" }
        ])
      }))

    it.effect("should preserve examples when adding subcommands", () =>
      Effect.gen(function*() {
        const root = Command.make("root").pipe(
          Command.withExamples([
            { command: "myapp root", description: "Run root command" }
          ]),
          Command.withSubcommands([Command.make("child")])
        )

        const helpDoc = toImpl(root).buildHelpDoc(["root"])

        Assert.equals(helpDoc.examples, [
          { command: "myapp root", description: "Run root command" }
        ])
      }))

    it.effect("should resolve examples from the command path", () =>
      Effect.gen(function*() {
        const deploy = Command.make("deploy").pipe(
          Command.withExamples(({ commandPath }) => [
            { command: `${commandPath.join(" ")} --yes`, description: "Take every default" }
          ]),
          Command.withSubcommands([Command.make("status")]),
          Command.withSharedFlags({ verbose: Flag.Boolean("verbose") })
        )
        const tool = Command.make("tool").pipe(Command.withSubcommands([deploy]))

        yield* Command.runWith(deploy, { version: "1.0.0" })(["--help"])
        const standalone = (yield* TestConsole.logLines).join("\n").split("\n").map((line) => line.trim())
        Assert.contains(standalone, "deploy --yes")
        Assert.notContains(standalone, "tool deploy --yes")

        yield* Command.runWith(tool, { version: "1.0.0" })(["deploy", "--help"])
        const mounted = (yield* TestConsole.logLines).join("\n").split("\n").map((line) => line.trim())
        Assert.contains(mounted, "tool deploy --yes")
      }).pipe(Effect.provide(TestLayer)))
  })

  describe("help docs", () => {
    it.effect("should include flag choices in help doc descriptions", () =>
      Effect.gen(function*() {
        const command = Command.make("tool", {
          mode: Flag.Literals("mode", ["dev", "prod"]).pipe(
            Flag.withDescription("Execution mode")
          ),
          format: Flag.Literals("format", ["json", "yaml"])
        })

        const helpDoc = toImpl(command).buildHelpDoc(["tool"])

        Assert.equals(helpDoc.flags, [
          {
            name: "mode",
            aliases: [],
            type: "choice",
            description: Option.some("Execution mode (choices: dev, prod)"),
            required: true
          },
          {
            name: "format",
            aliases: [],
            type: "choice",
            description: Option.some("(choices: json, yaml)"),
            required: true
          }
        ])
      }))

    it.effect("should render flag choices in formatted help output", () =>
      Effect.gen(function*() {
        const command = Command.make("tool", {
          mode: Flag.Literals("mode", ["dev", "prod"]).pipe(
            Flag.withDescription("Execution mode")
          )
        })
        const runCommand = Command.runWith(command, { version: "1.0.0" })

        yield* runCommand(["--help"])

        const stdout = (yield* TestConsole.logLines).join("\n")
        Assert.isTrue(stdout.includes("Execution mode (choices: dev, prod)"))
      }).pipe(Effect.provide(TestLayer)))
  })
})
