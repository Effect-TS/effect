import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, describe, it } from "@effect/vitest"
import * as Command from "effect/cli/Command"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import type * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import * as Sink from "effect/Sink"
import * as Stdio from "effect/Stdio"
import * as Stream from "effect/Stream"
import * as TestConsole from "effect/testing/TestConsole"
import * as TestTerminal from "effect/testing/TestTerminal"
import { command } from "../src/main.ts"
import type * as Template from "../src/Template.ts"

const templates: ReadonlyArray<Template.Template> = [{
  name: "starter",
  description: "A starter app",
  target: "web",
  component: "src/App.ts",
  start: "dev",
  files: { "package.json": "{\"scripts\":{\"dev\":\"vite\"}}", "src/App.ts": "", "src/App.cases.ts": "" }
}, {
  name: "native-macos",
  description: "A macOS app",
  target: "native",
  component: "src/App.ts",
  start: "start",
  files: { "package.json": "{\"scripts\":{\"pods\":\"pod install\",\"macos\":\"react-native run-macos\"}}" }
}]

// Records the install it is asked to run, and exits with `exitCode`.
const install = Effect.fnUntraced(function*(exitCode: number) {
  const fs = yield* FileSystem.FileSystem
  // The package name comes from the directory name.
  const directory = `${yield* fs.makeTempDirectoryScoped()}/My App`
  yield* fs.makeDirectory(directory)
  const spawned: Array<ChildProcess.StandardCommand> = []
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      spawned.push(command as ChildProcess.StandardCommand)
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr: Stream.empty,
        all: Stream.empty,
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(exitCode) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void)
      })
    })
  )
  const run = (args: ReadonlyArray<string>) =>
    Command.runWith(command(templates), { version: "0.0.0" })([directory, "--yes", ...args]).pipe(
      Effect.andThen(TestConsole.logLines),
      Effect.map((lines) => lines.join("\n")),
      Effect.provide(Layer.mergeAll(
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Stdio.layerTest({}),
        TestTerminal.layer(),
        TestConsole.layer
      ))
    )
  return { directory, spawned, run }
})

describe("create-effect-ui", () => {
  it.effect("writes a new project and lets Yarn create its lockfile", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const { directory, run, spawned } = yield* install(0)
      const output = yield* run(["--package-manager", "yarn"])
      assert.deepStrictEqual(JSON.parse(yield* fs.readFileString(`${directory}/package.json`)), {
        name: "my-app",
        scripts: { dev: "vite" }
      })
      assert.match(output, /Installing dependencies with yarn install…\s+Dependencies installed\./)
      assert.include(output, "/__workbench/")
      assert.match(output, /cd '[^'\n]*My App'\s+yarn dev/)
      assert.include(yield* fs.readFileString(`${directory}/README.md`), "src/App.ts")
      assert.deepStrictEqual(spawned[0]!.options.env, { YARN_ENABLE_IMMUTABLE_INSTALLS: "false" })
      assert.isTrue(spawned[0]!.options.extendEnv)
    }).pipe(Effect.scoped, Effect.provide([NodeFileSystem.layer, Path.layer])))

  it.effect("shows the native build steps for the selected package manager", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const { directory, run, spawned } = yield* install(0)
      const output = yield* run(["--example", "native-macos", "-p", "npm", "--no-install"])
      assert.isEmpty(spawned)
      assert.notInclude(output, "Dependencies installed")
      assert.notInclude(output, "/__workbench/")
      assert.match(output, /npm install\s+npm run pods\s+npm run macos/)
      const readme = yield* fs.readFileString(`${directory}/README.md`)
      assert.include(readme, "npm run pods\nnpm run macos")
      assert.notInclude(readme, "npm run test")
    }).pipe(Effect.scoped, Effect.provide([NodeFileSystem.layer, Path.layer])))

  it.effect("keeps Yarn's lockfile check for an existing lockfile, and fails with Yarn", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const { directory, run, spawned } = yield* install(1)
      const lockfile = `${directory}/yarn.lock`
      yield* fs.writeFileString(lockfile, "# locked\n")
      const exit = yield* Effect.exit(run(["--package-manager", "yarn", "--force"]))
      assert.isTrue(Exit.isFailure(exit))
      assert.isUndefined(spawned[0]!.options.env)
      assert.strictEqual(yield* fs.readFileString(lockfile), "# locked\n")
    }).pipe(Effect.scoped, Effect.provide([NodeFileSystem.layer, Path.layer])))
})
