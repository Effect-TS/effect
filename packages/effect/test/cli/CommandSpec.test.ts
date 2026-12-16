import { describe, it } from "@effect/vitest"
import { Config, Context, Effect, Option } from "effect"
import { Argument, Command, CommandSpec, Flag, GlobalFlag, Prompt } from "effect/cli"
import { Assert } from "effect/testing"

// Contract tests for the `CommandSpec` projection (EFF-3379). `resolve` is
// pure and synchronous: it reads a command tree without running handlers,
// prompts, `Config` or effectful defaults.

const specOf = (
  command: Command.Command.Any,
  path: ReadonlyArray<string>,
  options?: { readonly builtIns?: ReadonlyArray<GlobalFlag.GlobalFlag<any>> }
): CommandSpec.Spec => Option.getOrThrow(CommandSpec.resolve(command, path, options))

const flagOf = (spec: CommandSpec.Spec, name: string): CommandSpec.Flag => {
  const flag = spec.flags.find((flag) => flag.name === name)
  Assert.defined(flag, `flag --${name} not found`)
  return flag
}

const argumentOf = (spec: CommandSpec.Spec, name: string): CommandSpec.Argument => {
  const argument = spec.arguments.find((argument) => argument.name === name)
  Assert.defined(argument, `argument <${name}> not found`)
  return argument
}

describe("CommandSpec", () => {
  describe("resolve", () => {
    it("resolves a command by its name path and returns none for unknown paths", () => {
      const push = Command.make("push").pipe(Command.withDescription("Push migrations"))
      const db = Command.make("db").pipe(
        Command.withAlias("database"),
        Command.withSubcommands([push])
      )
      const app = Command.make("app").pipe(Command.withSubcommands([db]))

      const spec = specOf(app, ["app", "db", "push"])
      Assert.equals(spec.path, ["app", "db", "push"])
      Assert.strictEquals(spec.name, "push")
      Assert.strictEquals(spec.description, "Push migrations")

      // The root command resolves to itself.
      Assert.strictEquals(specOf(app, ["app"]).name, "app")

      // Paths are canonical names only: aliases, unknown segments, a foreign
      // root and the empty path are all rejected instead of resolving to the
      // deepest matching ancestor.
      Assert.isNone(CommandSpec.resolve(app, ["app", "database", "push"]))
      Assert.isNone(CommandSpec.resolve(app, ["app", "db", "pull"]))
      Assert.isNone(CommandSpec.resolve(app, ["other", "db"]))
      Assert.isNone(CommandSpec.resolve(app, []))
    })

    it("reports the effective flags of a path with their provenance", () => {
      const Region = GlobalFlag.Setting("region")({ flag: Flag.String("region").pipe(Flag.optional) })
      const leaf = Command.make("leaf", { topic: Flag.String("topic") })
      const admin = Command.make("admin").pipe(
        Command.withGlobalFlags([Region]),
        Command.withSubcommands([leaf])
      )
      const app = Command.make("app", { workspace: Flag.String("workspace") }).pipe(
        Command.withSharedFlags({ profile: Flag.String("profile") }),
        Command.withSubcommands([admin])
      )

      const spec = specOf(app, ["app", "admin", "leaf"])

      // Local first, then inherited shared flags root to leaf, then globals
      // with built-ins ahead of declarations. Flags local to an ancestor
      // (`--workspace`) are not part of the leaf's surface.
      Assert.equals(
        spec.flags.map((flag) => [flag.name, flag.scope] as const),
        [
          ["topic", { _tag: "Local" }],
          ["profile", { _tag: "Inherited", declaredBy: ["app"] }],
          ["help", { _tag: "Global", declaredBy: undefined, kind: "Action" }],
          ["version", { _tag: "Global", declaredBy: undefined, kind: "Action" }],
          ["wizard", { _tag: "Global", declaredBy: undefined, kind: "Action" }],
          ["completions", { _tag: "Global", declaredBy: undefined, kind: "Action" }],
          ["log-level", { _tag: "Global", declaredBy: undefined, kind: "Setting" }],
          ["region", { _tag: "Global", declaredBy: ["app", "admin"], kind: "Setting" }]
        ]
      )

      // Built-ins come from the options and default to `GlobalFlag.BuiltIns`.
      const withoutBuiltIns = specOf(app, ["app", "admin", "leaf"], { builtIns: [] })
      Assert.equals(
        withoutBuiltIns.flags.map((flag) => flag.name),
        ["topic", "profile", "region"]
      )

      // A global declared on a descendant is not active on its ancestors.
      Assert.isFalse(specOf(app, ["app"]).flags.some((flag) => flag.name === "region"))
    })

    it("includes hidden flags and unlisted subcommands and marks them", () => {
      const secret = Command.make("experimental-foo").pipe(Command.unlisted)
      const deploy = Command.make("deploy").pipe(
        Command.withAlias("d"),
        Command.withShortDescription("Deploy"),
        Command.withDescription("Deploy the application")
      )
      const app = Command.make("app", {
        debugPort: Flag.Int("debug-port").pipe(Flag.withHidden),
        verbose: Flag.Boolean("verbose")
      }).pipe(
        Command.withSubcommands([
          { group: "Ops", commands: [deploy] },
          secret
        ])
      )

      const spec = specOf(app, ["app"], { builtIns: [] })

      Assert.equals(
        spec.flags.map((flag) => [flag.name, flag.hidden] as const),
        [["debug-port", true], ["verbose", false]]
      )

      // Same order as help: ungrouped subcommands first, then groups in
      // declaration order. An aliased subcommand is listed once, with its
      // alias as data.
      Assert.equals(spec.subcommands, [
        {
          name: "experimental-foo",
          alias: undefined,
          group: undefined,
          unlisted: true,
          shortDescription: undefined,
          description: undefined
        },
        {
          name: "deploy",
          alias: "d",
          group: "Ops",
          unlisted: false,
          shortDescription: "Deploy",
          description: "Deploy the application"
        }
      ])
    })

    it("describes the input surface of a flag without collapsing types", () => {
      const app = Command.make("app", {
        port: Flag.Int("port").pipe(
          Flag.withAlias("p"),
          Flag.withDescription("Port to listen on"),
          Flag.withMetavar("PORT")
        ),
        config: Flag.FileText("config"),
        format: Flag.Literals("format", ["json", "table"]),
        force: Flag.Boolean("force"),
        dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
        quiet: Flag.Boolean("quiet").pipe(Flag.withoutNegation),
        color: Flag.String("color").pipe(Flag.withOptionalValue("auto"))
      })

      const spec = specOf(app, ["app"], { builtIns: [] })

      const port = flagOf(spec, "port")
      Assert.equals(port.aliases, ["p"])
      Assert.strictEquals(port.description, "Port to listen on")
      Assert.equals(port.type, { _tag: "Int" })
      Assert.strictEquals(port.typeName, "integer")
      Assert.strictEquals(port.metavar, "PORT")
      Assert.isTrue(port.required)
      Assert.equals(port.fallbacks, [])

      Assert.equals(flagOf(spec, "config").type, { _tag: "FileText" })
      Assert.equals(flagOf(spec, "format").type, { _tag: "Choice", values: ["json", "table"] })

      // A bare boolean flag fails with MissingOption when omitted, like any
      // other flag; only a fallback makes it optional. Help's display rule
      // (booleans never shown as required) is not the parser's rule.
      const force = flagOf(spec, "force")
      Assert.isTrue(force.required)
      Assert.strictEquals(force.negation, "no-force")
      Assert.isFalse(flagOf(spec, "dry-run").required)
      Assert.strictEquals(flagOf(spec, "quiet").negation, undefined)

      Assert.strictEquals(flagOf(spec, "color").optionalValue, "auto")
    })

    it("records fallbacks structurally in the order they are consulted, without executing them", () => {
      let defaultEvaluated = false
      let promptBuilt = false

      const app = Command.make("app", {
        port: Flag.Int("port").pipe(
          Flag.withFallbackConfig(Config.Int("PORT")),
          Flag.withDefault(8080)
        ),
        token: Flag.String("token").pipe(Flag.withFallbackConfig(Config.String("TOKEN"))),
        retries: Flag.Int("retries").pipe(
          Flag.withDefault(Effect.sync(() => {
            defaultEvaluated = true
            return 3
          }))
        ),
        name: Flag.String("name").pipe(
          Flag.withFallbackPrompt(Effect.sync(() => {
            promptBuilt = true
            return Prompt.String({ message: "Name" })
          }))
        ),
        tag: Flag.String("tag").pipe(Flag.optional)
      })

      const spec = specOf(app, ["app"], { builtIns: [] })

      const port = flagOf(spec, "port")
      Assert.isFalse(port.required)
      Assert.equals(port.fallbacks, [
        { _tag: "Config" },
        { _tag: "Default", value: 8080 }
      ])

      // A config fallback alone does not make the flag optional on the
      // command line; the parser still fails when neither supplies a value.
      const token = flagOf(spec, "token")
      Assert.isTrue(token.required)
      Assert.equals(token.fallbacks, [{ _tag: "Config" }])

      Assert.equals(flagOf(spec, "retries").fallbacks, [{ _tag: "DefaultEffect" }])
      Assert.equals(flagOf(spec, "name").fallbacks, [{ _tag: "Prompt" }])
      Assert.isFalse(defaultEvaluated)
      Assert.isFalse(promptBuilt)

      const tag = flagOf(spec, "tag")
      Assert.isFalse(tag.required)
      Assert.equals(tag.fallbacks, [])
    })

    it("carries user annotations and keeps metadata through later combinators", () => {
      const EnvVar = Context.Service<never, string>("effect/test/cli/CommandSpec/EnvVar")

      const app = Command.make("app", {
        port: Flag.Int("port").pipe(
          Flag.withDefault(8080),
          Flag.annotate(EnvVar, "APP_PORT"),
          Flag.withAlias("p"),
          Flag.withMetavar("PORT")
        ),
        plain: Flag.String("plain")
      })

      const spec = specOf(app, ["app"], { builtIns: [] })

      const port = flagOf(spec, "port")
      Assert.strictEquals(Context.get(port.annotations, EnvVar), "APP_PORT")
      Assert.equals(port.fallbacks, [{ _tag: "Default", value: 8080 }])
      Assert.equals(port.aliases, ["p"])
      Assert.strictEquals(port.metavar, "PORT")

      Assert.isNone(Context.getOption(flagOf(spec, "plain").annotations, EnvVar))
    })

    it("reports argument requiredness and variadic bounds", () => {
      const app = Command.make("app", {
        target: Argument.String("target"),
        files: Argument.String("files").pipe(Argument.variadic),
        names: Argument.String("names").pipe(Argument.atLeast(1))
      })

      const spec = specOf(app, ["app"], { builtIns: [] })

      const target = argumentOf(spec, "target")
      Assert.isTrue(target.required)
      Assert.strictEquals(target.variadic, undefined)

      // A zero-minimum variadic accepts no values, so it is not required.
      const files = argumentOf(spec, "files")
      Assert.isFalse(files.required)
      Assert.equals(files.variadic, { min: undefined, max: undefined })

      const names = argumentOf(spec, "names")
      Assert.isTrue(names.required)
      Assert.equals(names.variadic, { min: 1, max: undefined })
    })

    it("reports each alternative branch with the wrappers on its own path", () => {
      const app = Command.make("app", {
        config: Flag.String("config").pipe(
          Flag.orElse(() => Flag.String("config-url").pipe(Flag.withDefault("https://example.com/config")))
        ),
        output: Flag.String("output").pipe(
          Flag.withDefault("stdout"),
          Flag.orElse(() => Flag.String("output-file"))
        ),
        format: Flag.String("format").pipe(
          Flag.orElse(() => Flag.String("format-file")),
          Flag.withDefault("json")
        )
      })

      const spec = specOf(app, ["app"], { builtIns: [] })

      // Metadata is branch-local: a wrapper describes the singles beneath it
      // and nothing else. `required` therefore says whether this entry fails
      // when absent with no fallback on its own path; it does not say the
      // whole parameter fails, since a sibling alternative may satisfy it.
      const config = flagOf(spec, "config")
      Assert.isTrue(config.required)
      Assert.equals(config.fallbacks, [])
      const configUrl = flagOf(spec, "config-url")
      Assert.isFalse(configUrl.required)
      Assert.equals(configUrl.fallbacks, [{ _tag: "Default", value: "https://example.com/config" }])

      // A default on the main branch is not copied onto the alternative.
      Assert.equals(flagOf(spec, "output").fallbacks, [{ _tag: "Default", value: "stdout" }])
      const outputFile = flagOf(spec, "output-file")
      Assert.isTrue(outputFile.required)
      Assert.equals(outputFile.fallbacks, [])

      // A wrapper outside the alternation applies to every branch.
      for (const name of ["format", "format-file"]) {
        const flag = flagOf(spec, name)
        Assert.isFalse(flag.required, name)
        Assert.equals(flag.fallbacks, [{ _tag: "Default", value: "json" }])
      }
    })

    it("derives omission from wrappers outside a variadic, never from per-item ones", () => {
      const app = Command.make("app", {
        files: Argument.String("files").pipe(Argument.withDefault("README.md"), Argument.atLeast(1)),
        tags: Flag.String("tag").pipe(Flag.withDefault("untagged"), Flag.atLeast(1)),
        names: Argument.String("names").pipe(Argument.atLeast(1), Argument.withDefault(["anonymous"]))
      })

      const spec = specOf(app, ["app"], { builtIns: [] })

      // A per-item default inside the variadic does not satisfy the outer
      // minimum: empty input still fails with MissingArgument/MissingOption.
      const files = argumentOf(spec, "files")
      Assert.isTrue(files.required)
      Assert.equals(files.fallbacks, [])
      Assert.equals(files.variadic, { min: 1, max: undefined })
      const tags = flagOf(spec, "tag")
      Assert.isTrue(tags.required)
      Assert.equals(tags.fallbacks, [])

      // A default applied outside the variadic does satisfy omission.
      const names = argumentOf(spec, "names")
      Assert.isFalse(names.required)
      Assert.equals(names.fallbacks, [{ _tag: "Default", value: ["anonymous"] }])
      Assert.equals(names.variadic, { min: 1, max: undefined })
    })

    it("never reports an Action global as required", () => {
      const Print = GlobalFlag.Action({ flag: Flag.String("print"), run: () => Effect.void })
      const Region = GlobalFlag.Setting("region")({ flag: Flag.String("region") })
      const app = Command.make("app").pipe(Command.withGlobalFlags([Print, Region]))

      const spec = specOf(app, ["app"], { builtIns: [] })

      // The runner parses an Action only when it is present on the command
      // line, but parses every Setting on every run.
      Assert.isFalse(flagOf(spec, "print").required)
      Assert.isTrue(flagOf(spec, "region").required)
    })

    it("keeps an active global flag whose name a local flag shadows", () => {
      const release = Command.make("release", { version: Flag.String("version") })
      const app = Command.make("app").pipe(Command.withSubcommands([release]))

      const spec = specOf(app, ["app", "release"], { builtIns: [GlobalFlag.Version] })

      // The runner resolves the collision per token: `--version canary` reaches
      // the local flag while the unshadowed `-v` alias still prints the
      // version. Globals are deduplicated by identity only, as in help, so
      // both entries remain and a generator can still document `-v`.
      Assert.equals(
        spec.flags.map((flag) => [flag.name, flag.scope._tag, flag.aliases] as const),
        [["version", "Local", []], ["version", "Global", ["v"]]]
      )
    })

    it("resolves examples for the requested path", () => {
      const deploy = Command.make("deploy").pipe(
        Command.withExamples(({ commandPath }) => [
          { command: `${commandPath.join(" ")} --prod`, description: "Deploy to production" }
        ])
      )
      const app = Command.make("app").pipe(Command.withSubcommands([deploy]))

      Assert.equals(specOf(app, ["app", "deploy"]).examples, [
        { command: "app deploy --prod", description: "Deploy to production" }
      ])
    })
  })
})
