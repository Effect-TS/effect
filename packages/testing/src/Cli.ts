/**
 * The command of the `etest` binary: `TestCommand`'s command, named `etest`,
 * on the configuration of a file that it finds or that `--config` names.
 *
 * - {@link configFile}: the `--config <file>` flag, global to the command and
 *   its subcommands.
 * - {@link resolve}: the configuration and its root, from that file.
 * - {@link command}: `TestCommand.makeEffect` on {@link resolve}, named
 *   `etest`, so `etest [paths...] [flags]` runs the tests and `etest mcp`
 *   serves the MCP server, with every flag and subcommand of `TestCommand`.
 * - {@link layer}: the default workers and the store of runs.
 * - {@link run}: the command, run on the arguments of the process.
 *
 * **Details**
 *
 * The configuration file is the one `--config` names, or else the first
 * `etest.config.ts`, `etest.config.mts`, `etest.config.js` or
 * `etest.config.mjs` in the current directory or a directory above it
 * (`TestConfig.find`). Its default export is the configuration
 * (`TestConfig.load`), and its directory is the root of the run. Without one
 * the command fails with a `TestCommand.UsageError`, which exits with code 2.
 *
 * Files of a project that names no `workers`, in a configuration that names
 * none either, run on child processes (`NodeTestWorker.layerProcesses`) whose
 * entry is `WorkerEntry.node`.
 *
 * **Example** (A configuration for the binary)
 *
 * ```ts
 * // etest.config.ts, run with `npx etest`
 * import { WorkerEntry } from "@effect/testing"
 * import { TestConfig } from "effect/testing/runner"
 *
 * export default TestConfig.make({
 *   projects: [
 *     { name: "unit", files: "test/**\/*.test.ts" },
 *     { name: "dom", files: "test/**\/*.dom.ts", workers: WorkerEntry.layer({ environment: "@effect/testing/environments/happy-dom" }) }
 *   ]
 * })
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"
import * as GlobalFlag from "effect/cli/GlobalFlag"
import * as Effect from "effect/Effect"
import type * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as TestCommand from "effect/testing/runner/TestCommand"
import * as TestConfig from "effect/testing/runner/TestConfig"
import type * as TestRunner from "effect/testing/runner/TestRunner"
import type * as TestStore from "effect/testing/runner/TestStore"

/**
 * The `--config <file>` flag: the configuration file, instead of the one
 * {@link resolve} finds. A global flag, so `etest mcp --config <file>` takes
 * it too.
 *
 * @stability unstable
 * @category flags
 * @since 4.3.0
 */
export const configFile: GlobalFlag.Setting<"config", Option.Option<string>> = GlobalFlag.Setting("config")({
  flag: Flag.String("config").pipe(
    Flag.withDescription(
      `The configuration file; by default the first of ${
        TestConfig.fileNames.join(", ")
      } in the current directory or a directory above it`
    ),
    Flag.optional
  )
})

/**
 * The configuration of the run and its root: the configuration file that
 * {@link configFile} names, relative to the current directory, or else the
 * one `TestConfig.find` finds from the current directory, loaded with
 * `TestConfig.load`; the root is the directory of the file. Fails with a
 * `TestCommand.UsageError` when there is no configuration file or it cannot
 * be loaded.
 *
 * @stability unstable
 * @category commands
 * @since 4.3.0
 */
export const resolve: Effect.Effect<
  { readonly config: TestConfig.Input; readonly root: string; readonly configFile?: string | undefined },
  TestCommand.UsageError,
  GlobalFlag.Setting.Identifier<"config"> | FileSystem.FileSystem | Path.Path
> = Effect.gen(function*() {
  const path = yield* Path.Path
  const named = yield* configFile
  let file: string
  if (Option.isSome(named)) {
    file = path.resolve(named.value)
  } else {
    const directory = path.resolve(".")
    const found = yield* TestConfig.find(directory).pipe(
      Effect.mapError((cause) =>
        new TestCommand.UsageError({ message: `could not look for a configuration file: ${cause.message}`, cause })
      )
    )
    if (Option.isNone(found)) {
      return yield* new TestCommand.UsageError({
        message: `no configuration file in ${directory} or a directory above it: ${TestConfig.fileNames.join(", ")}`
      })
    }
    file = found.value
  }
  const config = yield* TestConfig.load(file).pipe(
    Effect.mapError((cause) => new TestCommand.UsageError({ message: cause.message, cause }))
  )
  return { config, root: path.dirname(file), configFile: Option.getOrUndefined(named) }
})

const cliLayer: Layer.Layer<TestRunner.Workers | TestStore.TestStore> = Layer.unwrap(
  Effect.promise(async () => {
    const [{ layer }, TestStore] = await Promise.all([
      import("./WorkerEntry.ts"),
      import("effect/testing/runner/TestStore")
    ])
    return Layer.mergeAll(layer(), TestStore.layerMemory({ maxRuns: 100 }))
  })
)

/**
 * The command of the `etest` binary: `TestCommand.makeEffect` on
 * {@link resolve}, named `etest`, with the {@link configFile} flag.
 *
 * @stability unstable
 * @category commands
 * @since 4.3.0
 */
export const command = TestCommand.makeEffect(resolve, { name: "etest", layer: cliLayer }).pipe(
  Command.withGlobalFlags([configFile])
)

/**
 * What the `etest` binary provides to its {@link command} besides the
 * platform: the workers of the files of a project and configuration that
 * name none, child processes on `WorkerEntry.node`
 * (`NodeTestWorker.layerProcesses`), and a store of runs in memory
 * (`TestStore.layerMemory`), keeping the latest 100 runs for the MCP server.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer: Layer.Layer<TestRunner.Workers | TestStore.TestStore> = cliLayer

/**
 * Runs the {@link command} on the arguments of the process, with
 * {@link layer}. The `etest` binary runs it with Node's services
 * (`NodeServices.layer`) under `NodeRuntime.runMain`.
 *
 * @stability unstable
 * @category commands
 * @since 4.3.0
 */
export const run = (options: { readonly version: string }) => Command.run(command, options)
