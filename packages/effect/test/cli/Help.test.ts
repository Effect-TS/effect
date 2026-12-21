import { assert, describe, expect, it, vi } from "@effect/vitest"
import { Config, Context, Effect, FileSystem, Layer, Option, Path, Redacted, Schema } from "effect"
import { Argument, CliError, CliOutput, Command, Flag, GlobalFlag } from "effect/cli"
import { toImpl } from "effect/cli/internal/command"
import { TestConsole, TestTerminal } from "effect/testing"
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
  CliOutputLayer
)

const runCommand = Effect.fnUntraced(
  function*(command: ReadonlyArray<string>) {
    yield* Cli.run(command)
    const output = yield* TestConsole.logLines
    return output.join("\n")
  }
)

const runSharedFlagsApp = Command.runWith(
  Command.make("app").pipe(
    Command.withSharedFlags({ profile: Flag.String("profile") }),
    Command.withSubcommands([Command.make("deploy", { target: Flag.String("target") })])
  ),
  { version: "1.0.0" }
)

const withFormatter = (options: Parameters<typeof CliOutput.defaultFormatter>[0]) =>
  Effect.provide(Layer.merge(TestLayer, CliOutput.layer(CliOutput.defaultFormatter({ colors: false, ...options }))))

describe("CliOutput.displayWidth", { concurrent: false }, () => {
  it("constructs the segmenter only on the first width calculation", async () => {
    vi.resetModules()
    const segmenter = vi.spyOn(Intl, "Segmenter")
    try {
      const { displayWidth } = await import("effect/cli/CliOutput")
      assert.strictEqual(segmenter.mock.calls.length, 0)
      displayWidth("ファイル")
      assert.strictEqual(segmenter.mock.calls.length, 1)
      displayWidth("1️⃣")
      assert.strictEqual(segmenter.mock.calls.length, 1)
    } finally {
      segmenter.mockRestore()
    }
  })

  it("measures terminal cells", () => {
    assert.strictEqual(CliOutput.displayWidth(""), 0)
    assert.strictEqual(CliOutput.displayWidth("file"), 4)
    assert.strictEqual(CliOutput.displayWidth("ファイル"), 8)
    assert.strictEqual(CliOutput.displayWidth("e\u0301"), 1)
    assert.strictEqual(CliOutput.displayWidth("1️⃣"), 2)
    assert.strictEqual(CliOutput.displayWidth("\u001B[31mファイル\u001B[0m"), 8)
  })
})

describe("Command help output", () => {
  it("marks omittable flags as not required in structured help", () => {
    const command = Command.make("app", {
      required: Flag.String("required"),
      optional: Flag.String("optional").pipe(Flag.optional),
      defaulted: Flag.String("defaulted").pipe(Flag.withDefault("output.txt"))
    })
    const help = toImpl(command).buildHelpDoc(["app"])

    assert.deepStrictEqual(help.flags.map((flag) => flag.required), [true, false, false])
  })

  it("renders the type of a flag with an optional value as optional", () => {
    const command = Command.make("app", {
      watch: Flag.Literals("watch", ["first-failure", "until-done"]).pipe(Flag.withOptionalValue("first-failure"))
    })
    const help = toImpl(command).buildHelpDoc(["app"])
    assert.deepStrictEqual(help.flags.map((flag) => flag.type), ["[=choice]"])
  })

  it("marks omittable arguments as not required in structured help", () => {
    const requiredVariadic = Command.make("app", {
      files: Argument.String("files").pipe(Argument.variadic({ min: 1 }))
    })
    const optionalVariadic = Command.make("app", {
      files: Argument.String("files").pipe(Argument.variadic())
    })
    const defaulted = Command.make("app", {
      output: Argument.String("output").pipe(Argument.withDefault("output.txt"))
    })

    assert.deepStrictEqual(
      [
        toImpl(requiredVariadic).buildHelpDoc(["app"]).args![0].required,
        toImpl(optionalVariadic).buildHelpDoc(["app"]).args![0].required,
        toImpl(defaulted).buildHelpDoc(["app"]).args![0].required
      ],
      [true, false, false]
    )
  })

  it.effect("renders static defaults", () =>
    Effect.gen(function*() {
      const verbose = GlobalFlag.Setting("verbose")({
        flag: Flag.Boolean("verbose").pipe(Flag.withDescription("Log more"), Flag.withDefault(false))
      })
      const serve = Command.make("serve", {
        dir: Argument.String("dir").pipe(
          Argument.withDescription("Directory to serve"),
          Argument.withDefault(".")
        ),
        port: Flag.Int("port").pipe(
          Flag.withDescription("Port to listen on"),
          Flag.withDefault(8080)
        ),
        open: Flag.Boolean("open").pipe(
          Flag.withDescription("Open a browser"),
          Flag.withDefault(true)
        )
      })
      const root = Command.make("app").pipe(
        Command.withSharedFlags({ retries: Flag.Int("retries").pipe(Flag.withDefault(0)) }),
        Command.withGlobalFlags([verbose]),
        Command.withSubcommands([serve])
      )

      yield* Command.runWith(root, { version: "1.0.0" })(["serve", "--help"])
      const helpText = (yield* TestConsole.logLines).join("\n")

      expect(helpText).toMatchInlineSnapshot(`
        "USAGE
          app serve [flags] [<dir>]

        ARGUMENTS
          dir string    Directory to serve (default: ".")

        FLAGS
          --port integer    Port to listen on (default: 8080)
          --open            Open a browser (default: true)

        INHERITED FLAGS
          --retries integer    (default: 0)

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)
          --verbose                                                           Log more (default: false)"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it("records only reachable static defaults in structured help", () => {
    const command = Command.make("app", {
      fromConfig: Flag.Int("from-config").pipe(Flag.withFallbackConfig(Config.Int("PORT")), Flag.withDefault(8080)),
      effectful: Flag.String("effectful").pipe(Flag.withDefault(Effect.succeed("computed"))),
      shadowed: Flag.String("shadowed").pipe(Flag.optional, Flag.withDefault(Option.some("outer"))),
      composed: Flag.String("primary").pipe(
        Flag.orElse(() => Flag.String("secondary")),
        Flag.withDefault("both")
      ),
      items: Flag.String("item").pipe(Flag.withDefault("each"), Flag.atLeast(0)),
      token: Flag.Redacted("token").pipe(Flag.withDefault(Redacted.make("secret"))),
      zeroMin: Flag.String("zero-min").pipe(Flag.atLeast(0), Flag.withDefault("all")),
      oneMin: Flag.String("one-min").pipe(Flag.atLeast(1), Flag.withDefault("all")),
      level: Flag.ChoiceWithValue("level", [["low", 1], ["high", 2]] as const).pipe(Flag.withDefault(2)),
      unknownLevel: Flag.ChoiceWithValue("unknown-level", [["low", 1]] as const).pipe(Flag.withDefault(3)),
      doubled: Flag.ChoiceWithValue("doubled", [["short", 1], ["long", 2]] as const).pipe(
        Flag.map((n) => n * 2),
        Flag.withDefault(2)
      ),
      doubledItems: Flag.ChoiceWithValue("doubled-item", [["short", 1], ["long", 2]] as const).pipe(
        Flag.map((n) => n * 2),
        Flag.atLeast(1),
        Flag.withDefault(2)
      ),
      repeatedKey: Flag.ChoiceWithValue("repeated-key", [["foo", 1], ["foo", 2]] as const).pipe(Flag.withDefault(1)),
      millis: Flag.Int("secs").pipe(Flag.map((s) => s * 1000), Flag.withDefault(5000)),
      positive: Flag.Int("positive").pipe(Flag.filter((n) => n > 0, () => "positive"), Flag.withDefault(1)),
      checked: Flag.Int("checked").pipe(
        Flag.withSchema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 }))),
        Flag.withDefault(3)
      ),
      decoded: Flag.String("decoded").pipe(Flag.withSchema(Schema.NumberFromString), Flag.withDefault(3))
    })
    const help = toImpl(command).buildHelpDoc(["app"])

    assert.deepStrictEqual(
      help.flags.map((flag) => [flag.name, flag.defaultValue]),
      [
        ["from-config", 8080],
        ["effectful", undefined],
        ["shadowed", undefined],
        ["primary", undefined],
        ["secondary", undefined],
        ["item", undefined],
        ["token", undefined],
        ["zero-min", undefined],
        ["one-min", "all"],
        ["level", "high"],
        ["unknown-level", undefined],
        ["doubled", undefined],
        ["doubled-item", undefined],
        ["repeated-key", undefined],
        ["secs", undefined],
        ["positive", 1],
        ["checked", 3],
        ["decoded", undefined]
      ]
    )
  })

  it("derives requiredness from each alternative's own path", () => {
    const command = Command.make("app", {
      target: Flag.String("remote").pipe(Flag.orElse(() => Flag.String("local").pipe(Flag.withDefault("here")))),
      source: Argument.String("source").pipe(
        Argument.orElse(() => Argument.String("fallback").pipe(Argument.withDefault("here")))
      )
    })
    const help = toImpl(command).buildHelpDoc(["app"])

    assert.deepStrictEqual(
      help.flags.map((flag) => [flag.name, flag.required, flag.defaultValue]),
      [["remote", true, undefined], ["local", false, "here"]]
    )
    assert.deepStrictEqual(
      help.args!.map((arg) => [arg.name, arg.required, arg.defaultValue]),
      [["source", true, undefined], ["fallback", false, "here"]]
    )
    assert.strictEqual(help.usage, "app [flags] [<source> | <fallback>]")

    const required = Command.make("app", {
      source: Argument.String("path").pipe(Argument.orElse(() => Argument.String("url").pipe(Argument.atLeast(1))))
    })
    assert.strictEqual(toImpl(required).buildHelpDoc(["app"]).usage, "app [flags] (<path> | <url...>)")

    const shadowed = Command.make("app", {
      count: Argument.Int("count").pipe(
        Argument.withDefault(1),
        Argument.orElse(() => Argument.String("label").pipe(Argument.withDefault("auto")))
      ),
      mode: Flag.String("primary").pipe(
        Flag.orElse(() => Flag.String("secondary").pipe(Flag.optional)),
        Flag.orElse(() => Flag.String("tertiary").pipe(Flag.withDefault("never")))
      )
    })
    const shadowedHelp = toImpl(shadowed).buildHelpDoc(["app"])
    assert.deepStrictEqual(
      shadowedHelp.args!.map((arg) => [arg.name, arg.defaultValue]),
      [["count", 1], ["label", undefined]]
    )
    assert.deepStrictEqual(
      shadowedHelp.flags.map((flag) => [flag.name, flag.defaultValue]),
      [["primary", undefined], ["secondary", undefined], ["tertiary", undefined]]
    )

    // An earlier branch that may fail on absence still reaches later defaults.
    const reachable = Command.make("app", {
      effectful: Flag.Int("effectful").pipe(
        Flag.withDefault(Effect.fail(new CliError.MissingOption({ option: "effectful" }))),
        Flag.orElse(() => Flag.Int("after-effectful").pipe(Flag.withDefault(42)))
      ),
      filtered: Flag.Int("filtered").pipe(
        Flag.withDefault(1),
        Flag.filter((n) => n > 5, () => "must be greater than 5"),
        Flag.orElse(() => Flag.Int("after-filtered").pipe(Flag.withDefault(42)))
      )
    })
    assert.deepStrictEqual(
      toImpl(reachable).buildHelpDoc(["app"]).flags.map((flag) => [flag.name, flag.defaultValue]),
      [["effectful", undefined], ["after-effectful", 42], ["filtered", 1], ["after-filtered", 42]]
    )
  })

  it("visits each alternative once", () => {
    let calls = 0
    let flag: Flag.Flag<string> = Flag.String("flag-0")
    for (let i = 1; i <= 50; i++) {
      const name = `flag-${i}`
      flag = flag.pipe(Flag.orElse(() => {
        calls++
        return Flag.String(name)
      }))
    }
    toImpl(Command.make("app", { flag })).buildHelpDoc(["app"])
    assert.strictEqual(calls, 50)
  })

  it("renders only safe scalar defaults", () => {
    const flag = (name: string, defaultValue: unknown) => ({
      name,
      aliases: [],
      type: "string",
      description: Option.none(),
      required: false,
      defaultValue
    })
    const helpText = CliOutput.defaultFormatter({ colors: false }).formatHelpDoc({
      description: "",
      usage: "app [flags] [<name>]",
      annotations: Context.empty(),
      args: [{
        name: "name",
        type: "string",
        description: Option.none(),
        required: false,
        variadic: false,
        defaultValue: "a \"b\""
      }],
      flags: [
        flag("empty", ""),
        flag("zero", 0),
        flag("off", false),
        flag("nan", NaN),
        flag("null", null),
        flag("object", { a: 1 }),
        flag("date", new Date(0))
      ]
    })

    expect(helpText).toMatchInlineSnapshot(`
      "USAGE
        app [flags] [<name>]

      ARGUMENTS
        name string    (default: "a \\"b\\"")

      FLAGS
        --empty string     (default: "")
        --zero string      (default: 0)
        --off string       (default: false)
        --nan string       
        --null string      
        --object string    
        --date string      "
    `)
  })

  it.effect("renders root command help", () =>
    Effect.gen(function*() {
      const helpText = yield* runCommand(["--help"])

      expect(helpText).toMatchInlineSnapshot(`
        "DESCRIPTION
          A comprehensive CLI tool demonstrating all features

        USAGE
          mycli <subcommand> [flags]

        FLAGS
          --debug, -d          Enable debug logging (default: false)
          --config, -c file    Path to configuration file
          --quiet, -q          Suppress non-error output (default: false)

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)

        SUBCOMMANDS
          admin            Administrative commands
          copy             Copy files or directories
          move             Move or rename files
          remove           Remove files or directories
          build            Build the project
          git              Git version control
          test-required    Test command with required option
          test-failing     Test command that always fails
          app              Application management
          app-nested       Application with nested services"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("aligns flag descriptions when flag names are long", () =>
    Effect.gen(function*() {
      const command = Command.make("tool", {
        short: Flag.String("short").pipe(Flag.withDescription("Short flag description")),
        veryLong: Flag.String("this-is-a-very-very-long-flag-name").pipe(
          Flag.withDescription("Long flag description")
        )
      })
      const run = Command.runWith(command, { version: "1.0.0" })

      yield* run(["--help"])

      const helpText = (yield* TestConsole.logLines).join("\n")
      const lines = helpText.split("\n")
      const shortLine = lines.find((line) => line.includes("--short"))
      const longLine = lines.find((line) => line.includes("--this-is-a-very-very-long-flag-name"))

      expect(shortLine).toBeDefined()
      expect(longLine).toBeDefined()
      expect(shortLine!.indexOf("Short flag description")).toBe(longLine!.indexOf("Long flag description"))
    }).pipe(Effect.provide(TestLayer)))

  it.effect("aligns flag descriptions when flag names contain wide graphemes", () =>
    Effect.gen(function*() {
      const command = Command.make("tool", {
        file: Flag.Boolean("ファイル").pipe(Flag.withDescription("Wide flag description")),
        emoji: Flag.Boolean("👩‍💻").pipe(Flag.withDescription("Emoji flag description")),
        verbose: Flag.Boolean("verbose").pipe(Flag.withDescription("ASCII flag description"))
      })
      const run = Command.runWith(command, { version: "1.0.0" })

      yield* run(["--help"])

      const lines = (yield* TestConsole.logLines).join("\n").split("\n")
      assert.include(lines, "  --ファイル    Wide flag description")
      assert.include(lines, "  --👩‍💻          Emoji flag description")
      assert.include(lines, "  --verbose     ASCII flag description")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("aligns flag descriptions when flag names contain zero-width code points", () =>
    Effect.gen(function*() {
      const command = Command.make("tool", {
        combining: Flag.Boolean("e\u0301").pipe(Flag.withDescription("Combining flag description")),
        zeroWidth: Flag.Boolean("a\u200Bb").pipe(Flag.withDescription("Zero-width flag description")),
        ascii: Flag.Boolean("abcd").pipe(Flag.withDescription("ASCII flag description"))
      })
      const run = Command.runWith(command, { version: "1.0.0" })

      yield* run(["--help"])

      const lines = (yield* TestConsole.logLines).join("\n").split("\n")
      assert.include(lines, "  --e\u0301       Combining flag description")
      assert.include(lines, "  --a\u200Bb      Zero-width flag description")
      assert.include(lines, "  --abcd    ASCII flag description")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("separates long subcommand and argument names from their descriptions", () =>
    Effect.gen(function*() {
      const child = Command.make("account:set-password", {
        account: Argument.String("existing-account-identifier").pipe(
          Argument.withDescription("Account to update")
        )
      }).pipe(Command.withDescription("Rewrite the credential hash"))
      const command = Command.make("demo").pipe(Command.withSubcommands([child]))
      const run = Command.runWith(command, { version: "1.0.0" })

      yield* run(["--help"])
      const rootHelp = yield* TestConsole.logLines

      yield* run(["account:set-password", "--help"])
      const allHelp = yield* TestConsole.logLines
      const childHelp = allHelp.slice(rootHelp.length)

      assert.isTrue(rootHelp.some((line) => String(line).includes("account:set-password Rewrite the credential hash")))
      assert.isTrue(
        childHelp.some((line) => String(line).includes("existing-account-identifier string Account to update"))
      )
    }).pipe(Effect.provide(TestLayer)))

  it.effect("hides flags marked with withHidden from help output", () =>
    Effect.gen(function*() {
      const command = Command.make("tool", {
        visible: Flag.String("visible").pipe(Flag.withDescription("Visible flag")),
        secret: Flag.String("experimental-foo").pipe(
          Flag.withDescription("Should not appear"),
          Flag.withHidden
        )
      })
      const run = Command.runWith(command, { version: "1.0.0" })

      yield* run(["--help"])

      const helpText = (yield* TestConsole.logLines).join("\n")
      expect(helpText).toContain("--visible")
      expect(helpText).not.toContain("--experimental-foo")
      expect(helpText).not.toContain("Should not appear")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("hidden flag still parses on the command line", () =>
    Effect.gen(function*() {
      let captured: string | undefined
      const command = Command.make("tool", {
        secret: Flag.String("experimental-foo").pipe(Flag.withHidden)
      }, (config) =>
        Effect.sync(() => {
          captured = config.secret
        }))
      const run = Command.runWith(command, { version: "1.0.0" })

      yield* run(["--experimental-foo", "value"])

      expect(captured).toBe("value")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("hidden flag name does not leak through unrecognized-flag suggestions", () =>
    Effect.gen(function*() {
      const command = Command.make("tool", {
        secret: Flag.String("experimental-foo").pipe(Flag.withHidden)
      }, () => Effect.void)
      const run = Command.runWith(command, { version: "1.0.0" })

      yield* run(["--experimental-fo", "value"]).pipe(
        Effect.catchTag("ShowHelp", () => Effect.void)
      )

      const errorText = (yield* TestConsole.errorLines).join("\n")
      const helpText = (yield* TestConsole.logLines).join("\n")
      expect(errorText + helpText).not.toContain("experimental-foo")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("summary replaces inherited and global flags with a pointer to the root help", () =>
    Effect.gen(function*() {
      yield* runSharedFlagsApp(["deploy", "--help"])
      const deployHelp = (yield* TestConsole.logLines).join("\n")

      expect(deployHelp).toContain("--target")
      expect(deployHelp).toContain("Run 'app --help' for inherited flags")
      expect(deployHelp).toContain("Run 'app --help' for global flags")
      expect(deployHelp).not.toContain("--profile")
      expect(deployHelp).not.toContain("--log-level")
    }).pipe(withFormatter({ inheritedFlags: "summary", globalFlags: "summary" })))

  it.effect("none omits inherited and global flags, but the root help keeps its own and global flags", () =>
    Effect.gen(function*() {
      yield* runSharedFlagsApp(["--help"])
      const rootHelp = (yield* TestConsole.logLines).join("\n")
      yield* runSharedFlagsApp(["deploy", "--help"])
      const deployHelp = (yield* TestConsole.logLines).join("\n").slice(rootHelp.length)

      expect(rootHelp).toContain("--profile")
      expect(rootHelp).toContain("GLOBAL FLAGS")
      expect(rootHelp).toContain("--log-level")
      expect(deployHelp).toContain("--target")
      expect(deployHelp).not.toContain("--profile")
      expect(deployHelp).not.toContain("--log-level")
      expect(deployHelp).not.toContain("Run 'app --help'")
    }).pipe(withFormatter({ inheritedFlags: "none", globalFlags: "none" })))

  it.effect("global flag summary points at the nearest command that declares global flags", () =>
    Effect.gen(function*() {
      const Region = GlobalFlag.Setting("region")({ flag: Flag.String("region").pipe(Flag.optional) })
      const run = Command.runWith(
        Command.make("app").pipe(
          Command.withSubcommands([
            Command.make("admin").pipe(
              Command.withGlobalFlags([Region]),
              Command.withSubcommands([Command.make("leaf")])
            )
          ])
        ),
        { version: "1.0.0" }
      )

      yield* run(["admin", "--help"])
      const adminHelp = (yield* TestConsole.logLines).join("\n")
      yield* run(["admin", "leaf", "--help"])
      const leafHelp = (yield* TestConsole.logLines).join("\n").slice(adminHelp.length)

      expect(adminHelp).toContain("--region")
      expect(leafHelp).not.toContain("--region")
      expect(leafHelp).toContain("Run 'app admin --help' for global flags")
    }).pipe(withFormatter({ globalFlags: "summary" })))

  it.effect("hides unlisted subcommands from help output", () =>
    Effect.gen(function*() {
      const visible = Command.make("visible").pipe(
        Command.withDescription("A visible subcommand")
      )
      const secret = Command.make("experimental-foo").pipe(
        Command.withDescription("Should not appear"),
        Command.unlisted
      )
      const root = Command.make("tool").pipe(
        Command.withSubcommands([visible, secret])
      )
      const run = Command.runWith(root, { version: "1.0.0" })

      yield* run(["--help"])

      const helpText = (yield* TestConsole.logLines).join("\n")
      expect(helpText).toContain("visible")
      expect(helpText).not.toContain("experimental-foo")
      expect(helpText).not.toContain("Should not appear")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("unlisted subcommand still parses on the command line", () =>
    Effect.gen(function*() {
      let invoked = false
      const secret = Command.make("experimental-foo").pipe(
        Command.unlisted,
        Command.withHandler(() =>
          Effect.sync(() => {
            invoked = true
          })
        )
      )
      const root = Command.make("tool").pipe(
        Command.withSubcommands([secret])
      )
      const run = Command.runWith(root, { version: "1.0.0" })

      yield* run(["experimental-foo"])

      expect(invoked).toBe(true)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("unlisted subcommand name does not leak through unknown-subcommand suggestions", () =>
    Effect.gen(function*() {
      const secret = Command.make("experimental-foo").pipe(Command.unlisted)
      const root = Command.make("tool").pipe(
        Command.withSubcommands([secret])
      )
      const run = Command.runWith(root, { version: "1.0.0" })

      yield* run(["experimental-fo"]).pipe(
        Effect.catchTag("ShowHelp", () => Effect.void)
      )

      const errorText = (yield* TestConsole.errorLines).join("\n")
      const helpText = (yield* TestConsole.logLines).join("\n")
      expect(errorText + helpText).not.toContain("experimental-foo")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("subcommand group with only unlisted commands disappears entirely", () =>
    Effect.gen(function*() {
      const secret = Command.make("experimental-foo").pipe(Command.unlisted)
      const root = Command.make("tool").pipe(
        Command.withSubcommands([secret])
      )
      const run = Command.runWith(root, { version: "1.0.0" })

      yield* run(["--help"])

      const helpText = (yield* TestConsole.logLines).join("\n")
      expect(helpText).not.toContain("SUBCOMMANDS")
      expect(helpText).not.toContain("<subcommand>")
    }).pipe(Effect.provide(TestLayer)))

  it.effect("renders command examples", () =>
    Effect.gen(function*() {
      const command = Command.make("login").pipe(
        Command.withDescription("Authenticate with Supabase"),
        Command.withExamples([
          { command: "myapp login", description: "Log in with browser OAuth" },
          { command: "myapp login --token sbp_abc123", description: "Log in with a token" },
          { command: "myapp login --logout" },
          { command: "myapp login --logout" },
          { command: "myapp login", description: "Log in with browser OAuth" }
        ])
      )
      const runLogin = Command.runWith(command, { version: "1.0.0" })

      yield* runLogin(["--help"])

      const output = (yield* TestConsole.logLines).join("\n")
      expect(output).toMatchInlineSnapshot(`
        "DESCRIPTION
          Authenticate with Supabase

        USAGE
          login [flags]

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)

        EXAMPLES
          # Log in with browser OAuth
          myapp login

          # Log in with a token
          myapp login --token sbp_abc123

          myapp login --logout
          myapp login --logout

          # Log in with browser OAuth
          myapp login"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("renders file command positional arguments", () =>
    Effect.gen(function*() {
      const helpText = yield* runCommand(["copy", "--help"])

      expect(helpText).toMatchInlineSnapshot(`
        "DESCRIPTION
          Copy files or directories

        USAGE
          mycli copy [flags] <source> <destination>

        ARGUMENTS
          source file         Source file or directory
          destination file    Destination path

        FLAGS
          --recursive, -r          Copy directories recursively (default: false)
          --force, -f              Overwrite existing files (default: false)
          --buffer-size integer    Buffer size in KB (default: 64)

        INHERITED FLAGS
          --debug, -d          Enable debug logging (default: false)
          --config, -c file    Path to configuration file
          --quiet, -q          Suppress non-error output (default: false)

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("renders variadic arguments", () =>
    Effect.gen(function*() {
      const helpText = yield* runCommand(["remove", "--help"])

      expect(helpText).toMatchInlineSnapshot(`
        "DESCRIPTION
          Remove files or directories

        USAGE
          mycli remove [flags] <files...>

        ARGUMENTS
          files... string    Files to remove

        FLAGS
          --recursive, -r    Remove directories and contents (default: false)
          --force, -f        Force removal without prompts (default: false)
          --verbose, -v      Explain what is being done (default: false)

        INHERITED FLAGS
          --debug, -d          Enable debug logging (default: false)
          --config, -c file    Path to configuration file
          --quiet, -q          Suppress non-error output (default: false)

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("renders deeply nested subcommand help", () =>
    Effect.gen(function*() {
      const helpText = yield* runCommand(["admin", "users", "list", "--help"])

      expect(helpText).toMatchInlineSnapshot(`
        "DESCRIPTION
          List all users in the system

        USAGE
          mycli admin users list [flags]

        FLAGS
          --format string    Output format (json, table, csv) (default: "table")
          --active           Show only active users (default: false)
          --verbose, -v      Show detailed information (default: false)

        INHERITED FLAGS
          --debug, -d          Enable debug logging (default: false)
          --config, -c file    Path to configuration file
          --quiet, -q          Suppress non-error output (default: false)
          --sudo               Run with elevated privileges (default: false)

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("renders mixed required and optional positional arguments", () =>
    Effect.gen(function*() {
      const helpText = yield* runCommand(["admin", "users", "create", "--help"])

      expect(helpText).toMatchInlineSnapshot(`
        "DESCRIPTION
          Create a new user account

        USAGE
          mycli admin users create [flags] <username> [<email>]

        ARGUMENTS
          username string    Username for the new user
          email string       Email address (optional) (optional)

        FLAGS
          --role string    User role (admin, user, guest)
          --notify, -n     Send notification email (default: false)

        INHERITED FLAGS
          --debug, -d          Enable debug logging (default: false)
          --config, -c file    Path to configuration file
          --quiet, -q          Suppress non-error output (default: false)
          --sudo               Run with elevated privileges (default: false)

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("renders intermediate subcommand shared flags and children", () =>
    Effect.gen(function*() {
      const helpText = yield* runCommand(["admin", "config", "--help"])

      expect(helpText).toMatchInlineSnapshot(`
        "DESCRIPTION
          Manage application configuration

        USAGE
          mycli admin config <subcommand> [flags]

        FLAGS
          --profile, -p string    Configuration profile to use

        INHERITED FLAGS
          --debug, -d          Enable debug logging (default: false)
          --config, -c file    Path to configuration file
          --quiet, -q          Suppress non-error output (default: false)
          --sudo               Run with elevated privileges (default: false)

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)

        SUBCOMMANDS
          set    Set configuration values
          get    Get configuration value"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("renders variadic arguments with a minimum count", () =>
    Effect.gen(function*() {
      const helpText = yield* runCommand(["admin", "config", "set", "--help"])

      expect(helpText).toMatchInlineSnapshot(`
        "DESCRIPTION
          Set configuration values

        USAGE
          mycli admin config set [flags] <key=value...>

        ARGUMENTS
          key=value... string    Configuration key-value pairs

        FLAGS
          --config-file, -f file    Write to specific config file

        INHERITED FLAGS
          --debug, -d             Enable debug logging (default: false)
          --config, -c file       Path to configuration file
          --quiet, -q             Suppress non-error output (default: false)
          --sudo                  Run with elevated privileges (default: false)
          --profile, -p string    Configuration profile to use

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("shared flags are visible in subcommand help while local flags stay local", () =>
    Effect.gen(function*() {
      const root = Command.make("tool", {
        workspace: Flag.String("workspace")
      }).pipe(
        Command.withSharedFlags({
          model: Flag.String("model")
        }),
        Command.withSubcommands([
          Command.make("chat", {
            topic: Flag.String("topic")
          })
        ])
      )

      const runRoot = Command.runWith(root, { version: "1.0.0" })

      yield* runRoot(["--help"])
      const rootHelp = yield* TestConsole.logLines
      expect(rootHelp.some((line) => String(line).includes("--workspace"))).toBe(true)
      expect(rootHelp.some((line) => String(line).includes("--model"))).toBe(true)

      yield* runRoot(["chat", "--help"])
      const allHelp = yield* TestConsole.logLines
      const chatHelp = allHelp.slice(rootHelp.length)
      expect(chatHelp.some((line) => String(line).includes("--workspace"))).toBe(false)
      expect(chatHelp.some((line) => String(line).includes("--model"))).toBe(true)
      expect(chatHelp.some((line) => String(line).includes("--topic"))).toBe(true)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("includes inherited shared flags in subcommand completions", () =>
    Effect.gen(function*() {
      const root = Command.make("tool").pipe(
        Command.withSharedFlags({
          workspace: Flag.String("workspace").pipe(Flag.withAlias("w"))
        }),
        Command.withSubcommands([
          Command.make("chat", {
            topic: Flag.String("topic").pipe(Flag.withAlias("t"))
          })
        ])
      )
      const runRoot = Command.runWith(root, { version: "1.0.0" })

      yield* runRoot(["--completions", "bash"])

      const completionScript = (yield* TestConsole.logLines).join("\n")
      const chatCompletions = completionScript.slice(completionScript.indexOf("_tool_chat()"))
      expect(chatCompletions).toContain(`_filtered_flags+=" --topic -t"`)
      expect(chatCompletions).toContain(`_filtered_flags+=" --workspace -w"`)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("renders grouped subcommands", () =>
    Effect.gen(function*() {
      const ungrouped = Command.make("ungrouped").pipe(
        Command.withDescription("This command is not in a group")
      )
      const init = Command.make("init").pipe(Command.withDescription("Create a new project"))
      const login = Command.make("login").pipe(Command.withDescription("Authenticate with the platform"))
      const start = Command.make("start").pipe(Command.withDescription("Start local services"))
      const stop = Command.make("stop").pipe(Command.withDescription("Stop local services"))
      const db = Command.make("db").pipe(Command.withDescription("Manage local database"))
      const projects = Command.make("projects").pipe(Command.withDescription("Manage cloud projects"))
      const functions = Command.make("functions").pipe(Command.withDescription("Manage edge functions"))

      const grouped = Command.make("tool").pipe(
        Command.withSubcommands([
          {
            group: "Quick Start",
            commands: [init, login]
          },
          {
            group: "Local Development",
            commands: [start, stop, db]
          },
          {
            group: "Management APIs",
            commands: [projects, functions]
          },
          ungrouped
        ])
      )

      const runGrouped = Command.runWith(grouped, { version: "1.0.0" })
      yield* runGrouped(["--help"])

      const helpText = (yield* TestConsole.logLines).join("\n")

      expect(helpText).toMatchInlineSnapshot(`
        "USAGE
          tool <subcommand> [flags]

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)

        SUBCOMMANDS
          ungrouped    This command is not in a group

        Quick Start:
          init     Create a new project
          login    Authenticate with the platform

        Local Development:
          start    Start local services
          stop     Stop local services
          db       Manage local database

        Management APIs:
          projects     Manage cloud projects
          functions    Manage edge functions"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("renders subcommand aliases in listings", () =>
    Effect.gen(function*() {
      const plan = Command.make("plan").pipe(
        Command.withAlias("p"),
        Command.withDescription("Draft a plan in your editor")
      )

      const root = Command.make("tool").pipe(Command.withSubcommands([plan]))
      const runRoot = Command.runWith(root, { version: "1.0.0" })

      yield* runRoot(["--help"])

      const helpText = (yield* TestConsole.logLines).join("\n")

      expect(helpText).toMatchInlineSnapshot(`
        "USAGE
          tool <subcommand> [flags]

        GLOBAL FLAGS
          --help, -h                                                          Show help information
          --version, -v                                                       Show version information
          --wizard                                                            Start wizard mode for a command
          --completions <bash|zsh|fish|powershell|sh|pwsh>                    Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh)
          --log-level <all|trace|debug|info|warn|warning|error|fatal|none>    Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none)

        SUBCOMMANDS
          plan, p    Draft a plan in your editor"
      `)
    }).pipe(Effect.provide(TestLayer)))

  it.effect("keeps subcommand flags in aliased completion contexts", () =>
    Effect.gen(function*() {
      const list = Command.make("list", {
        format: Flag.Literals("format", ["json", "text"])
      }).pipe(Command.withAlias("ls"))
      const root = Command.make("ctl").pipe(Command.withSubcommands([list]))
      const runRoot = Command.runWith(root, { version: "1.0.0" })

      yield* runRoot(["--completions", "bash"])

      const completion = (yield* TestConsole.logLines).join("\n")
      const aliasContext = completion.split("_ctl_ls()")[1]?.split("\n}")[0] ?? ""
      expect(aliasContext).toContain("--format")
    }).pipe(Effect.provide(TestLayer)))
})
