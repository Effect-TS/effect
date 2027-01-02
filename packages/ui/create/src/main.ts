// The `create-effect-ui` command. The build bundles it with the examples into
// one file, `dist/bin.js`.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Argument from "effect/cli/Argument"
import * as CliError from "effect/cli/CliError"
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"
import * as Prompt from "effect/cli/Prompt"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import * as Stdio from "effect/Stdio"
import * as Template from "./Template.ts"

const selectTemplate = (templates: ReadonlyArray<Template.Template>) =>
  Prompt.Select({
    message: "What would you like to create?",
    choices: [
      { title: "Starter app", description: "A minimal web app ready to edit", value: "starter" },
      { title: "Example", description: "Explore an Effect UI feature", value: "example" }
    ]
  }).pipe(Prompt.flatMap((choice) => {
    if (choice === "starter") return Prompt.succeed(choice)
    return Prompt.Select({
      message: "Which example?",
      choices: templates.filter((template) => template.name !== "starter").map((template) => ({
        title: template.target === "native" ? template.name : `${template.name} (${template.target})`,
        description: [template.description, Template.prerequisites(template)].filter(Boolean).join(". "),
        value: template.name
      }))
    })
  }))

const shellPath = (path: string) => {
  const directory = path.startsWith("-") ? `./${path}` : path
  return /^[\w./-]+$/.test(directory) ? directory : `'${directory.replaceAll("'", "'\\''")}'`
}

/**
 * The command, offering `templates`.
 *
 * @stability unstable
 */
export const command = (templates: ReadonlyArray<Template.Template>) => {
  const names = templates.map((template) => template.name)
  return Command.make("create-effect-ui", {
    directory: Argument.String("directory").pipe(
      Argument.withDescription(`Where to create the project (default: ${Template.defaultName})`),
      Argument.optional
    ),
    example: Flag.Literals("example", names).pipe(
      Flag.withAlias("e"),
      Flag.withDescription("Start with the starter app (default) or a named example"),
      Flag.optional
    ),
    packageManager: Flag.Literals("package-manager", Template.packageManagers).pipe(
      Flag.withAlias("p"),
      Flag.withDescription("The package manager to install with (default: the one running this command, else pnpm)"),
      Flag.optional
    ),
    yes: Flag.Boolean("yes").pipe(
      Flag.withAlias("y"),
      Flag.withDescription("Use the defaults instead of prompting"),
      Flag.withDefault(false)
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("Write into a directory that is not empty"),
      Flag.withDefault(false)
    ),
    install: Flag.Boolean("install").pipe(
      Flag.withDescription("Install dependencies (--no-install skips it)"),
      Flag.withDefault(true)
    )
  }, (input) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      // Prompt only a person: `--yes`, CI and agents get the defaults.
      const interactive = !input.yes && (yield* (yield* Stdio.Stdio).stdinIsTerminal)
      const choose = <A>(given: Option.Option<A>, prompt: Prompt.Prompt<A>, fallback: A) =>
        Option.isSome(given) ? Effect.succeed(given.value) : interactive ? prompt : Effect.succeed(fallback)

      const directory = yield* choose(
        input.directory,
        // A `default` would be prefilled, and typing would add to it.
        Prompt.String({ message: `Where should the project go? (${Template.defaultName})` }).pipe(
          Prompt.map((answer) => answer.trim() || Template.defaultName)
        ),
        Template.defaultName
      )
      const root = path.resolve(directory)
      if (!input.force && (yield* fs.exists(root)) && (yield* fs.readDirectory(root)).length > 0) {
        return yield* new CliError.UserError({
          cause: root,
          userMessage: `${directory} is not empty. Choose another directory, or pass --force to write into it.`
        })
      }

      const name = yield* choose(input.example, selectTemplate(templates), "starter")
      const template = templates.find((template) => template.name === name)!

      // The one running `npm create` and the like comes first.
      const detected = Template.detectPackageManager(process.env.npm_config_user_agent) ?? "pnpm"
      const packageManager = yield* choose(
        input.packageManager,
        Prompt.Select({
          message: "Which package manager?",
          choices: [detected, ...Template.packageManagers.filter((value) => value !== detected)].map((value) => ({
            title: value,
            value
          }))
        }),
        detected
      )

      const files = Template.render(template, {
        name: Template.packageName(path.basename(root)),
        packageManager
      })
      for (const [file, content] of Object.entries(files)) {
        const target = path.join(root, file)
        yield* fs.makeDirectory(path.dirname(target), { recursive: true })
        yield* typeof content === "string"
          ? fs.writeFileString(target, content)
          : fs.writeFile(target, Buffer.from(content.base64, "base64"))
      }
      yield* Console.log(`\nCreated ${directory} from the ${name === "starter" ? "starter app" : name + " example"}.\n`)

      const install = `${packageManager} install`
      if (input.install) {
        yield* Console.log(`Installing dependencies with ${install}…`)
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        // In CI, Yarn refuses to create a lockfile. An existing one keeps the check.
        const createLockfile = packageManager === "yarn" && !(yield* fs.exists(path.join(root, "yarn.lock")))
        // A shell finds `pnpm.cmd` and the like on Windows.
        const exitCode = yield* spawner.exitCode(ChildProcess.make(install, {
          cwd: root,
          shell: true,
          ...(createLockfile ? { env: { YARN_ENABLE_IMMUTABLE_INSTALLS: "false" }, extendEnv: true } : {}),
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit"
        }))
        if (exitCode !== 0) {
          return yield* new CliError.UserError({
            cause: exitCode,
            userMessage: `${install} failed. Fix the error above, then run it again in ${directory}.`
          })
        }
        yield* Console.log("Dependencies installed.\n")
      }

      const relative = path.relative(process.cwd(), root)
      const steps = [
        ...(relative === "" ? [] : [`cd ${shellPath(relative)}`]),
        ...(input.install ? [] : [install]),
        ...Template.firstRun(template, packageManager)
      ]
      const requirements = Template.prerequisites(template)
      if (Template.workbenchCase(template)) {
        yield* Console.log("Open /__workbench/ on the dev server to explore the cases.\n")
      }
      if (requirements) yield* Console.log(requirements)
      yield* Console.log(`Next:\n\n${steps.map((step) => `  ${step}`).join("\n")}\n`)
    }))
}

/** Runs the command with the process arguments. */
export const main = (templates: ReadonlyArray<Template.Template>, version: string): void =>
  Command.run(command(templates), { version }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain
  )
