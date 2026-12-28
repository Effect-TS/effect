// Run the repository's *.etest.ts suites with pnpm test-etest, test-etest-bun
// or test-etest-deno. TestCommand handles the normal CLI flags. This driver
// adds --workers, workspace resolution and independent checks that the runner
// discovers the expected files and reports a known failure.
import { Context, Data, Effect, Exit, Fiber, Layer, Option, Runtime, Schema } from "effect"
import { Command, Flag } from "effect/cli"
import { TestAnnotation } from "effect/testing"
import {
  TestCommand,
  type TestConfig,
  TestDiscovery,
  type TestEvent,
  TestMcp,
  TestReport,
  TestRpc,
  TestRunner,
  TestStore
} from "effect/testing/runner"
import { spawn } from "node:child_process"
import { globSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { root, writeImportMap } from "./etest-resolve.ts"

// `etest-resolve.ts` resolves it, which a static import would precede
const NodeRuntime = await import("@effect/platform-node/NodeRuntime")
const NodeServices = await import("@effect/platform-node/NodeServices")
const NodeTestWorker = await import("@effect/platform-node/NodeTestWorker")
const NodeWorker = await import("@effect/platform-node/NodeWorker")

const isBun = process.versions.bun !== undefined
const isDeno = (process.versions as Record<string, string | undefined>).deno !== undefined

if (isBun && !process.execArgv.some((arg) => arg.startsWith("--tsconfig-override="))) {
  console.error("On Bun, run with --tsconfig-override=tsconfig.tests.json, which resolves the imports of the tests")
  process.exit(2)
}

type Variant = "processes" | "threads" | "in-process"

// Discover independently so a broken runner cannot silently skip a suite.
const paths = globSync("packages/**/test/**/*.etest.ts", {
  cwd: root,
  exclude: (file) => file.includes("node_modules") || file.includes("__snapshots__")
}).sort()

// Use the same resolver and plain worker as the worker protocol tests.
const entry = new URL("../test/testing/fixtures/workers/entry.ts", import.meta.url)

// Deno needs an explicit import map for static imports. Its fork API cannot
// pass one. Keep worker output off stdout when serving MCP over stdio.
const denoProcesses = (protocol: boolean): Layer.Layer<TestRunner.Workers> => {
  const importMap = writeImportMap()
  const workers = TestRpc.layerWorkers({ capacity: NodeTestWorker.defaultCapacity() }).pipe(
    Layer.provide(
      NodeWorker.layer(() => {
        const child = spawn(process.execPath, ["run", "-A", `--import-map=${importMap}`, fileURLToPath(entry)], {
          stdio: ["inherit", protocol ? "pipe" : "inherit", "inherit", "ipc"],
          serialization: "advanced"
        })
        if (protocol) child.stdout?.pipe(process.stderr, { end: false })
        return child
      })
    )
  )
  return protocol ?
    Layer.flatMap(
      workers,
      (context) =>
        Layer.succeed(TestRunner.Workers, { ...Context.get(context, TestRunner.Workers), isolatedOutput: true })
    ) :
    workers
}

const workersOn = (variant: Variant, protocol = false): Layer.Layer<TestRunner.Workers> =>
  variant === "in-process"
    ? TestRpc.layerWorkersInProcess()
    : variant === "threads"
    ? NodeTestWorker.layerThreads(entry)
    : isDeno
    ? denoProcesses(protocol)
    : NodeTestWorker.layerProcesses(entry, {
      execArgv: [...process.execArgv]
    })

const project = "default"

// Start new files first, then the longest previous runs to minimize idle workers.
const durationsFile = join(root, "node_modules", ".cache", "etest", "durations.json")
const Durations = Schema.Record(Schema.String, Schema.Number)
const readDurations = (): Record<string, number> => {
  try {
    return Schema.decodeUnknownSync(Schema.fromJsonString(Durations))(readFileSync(durationsFile, "utf8"))
  } catch {
    return {}
  }
}
const durations = readDurations()
const writeDurations = (run: TestReport.Run<TestAnnotation.Encoded>): void => {
  const next = { ...durations }
  for (const file of run.files) {
    if (file.file !== undefined && file.startedAt !== undefined && file.endedAt !== undefined) {
      next[file.file] = file.endedAt - file.startedAt
    }
  }
  try {
    mkdirSync(dirname(durationsFile), { recursive: true })
    // another run may read it meanwhile
    const partial = `${durationsFile}.${process.pid}`
    writeFileSync(partial, JSON.stringify(next))
    renameSync(partial, durationsFile)
  } catch {
    // the order is only a matter of time
  }
}
const longestFirst = (a: string, b: string): number =>
  (durations[b] ?? Number.POSITIVE_INFINITY) - (durations[a] ?? Number.POSITIVE_INFINITY) || 0

// Reuse workers for speed. A crash or an unsettled attempt retires the worker.
const entries = [...paths]
  .sort(longestFirst)
  .map((file): TestDiscovery.Entry => ({ id: `${root}${file}`, file: `${root}${file}` }))
const config: TestConfig.Input = {
  projects: [{
    name: project,
    discover: TestDiscovery.make(() => Effect.succeed(entries)),
    isolate: false,
    run: { concurrency: 5 },
    // A total deadline for each file, including files that keep emitting events.
    timeout: "3 minutes"
  }]
}

// A canary did not hold: the process exits with 1, and the run printed why
class CanaryError extends Data.TaggedError("CanaryError") {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

// A fixture with one passing and one failing test
const canary: TestRunner.Job = { id: `${root}packages/effect/test/testing/fixtures/math-specs.ts` }

const decodeLeaks = (annotations: TestAnnotation.Encoded) =>
  TestAnnotation.decode(annotations, TestAnnotation.leaks, Schema.toCodecJson).pipe(Effect.orDie)

const command = Command.make(
  "etest",
  {
    ...TestCommand.flags,
    workers: Flag.Literals("workers", ["processes", "threads", "in-process"]).pipe(
      Flag.withDescription("What the files run on: child processes, worker threads, or this process"),
      Flag.withDefault("processes")
    )
  },
  Effect.fnUntraced(function*(input) {
    const options = yield* TestCommand.options(input, { root })
    const problems: Array<string> = []

    const kept = (file: string) =>
      (options.file === undefined || options.file === file.split(sep).join("/")) &&
      (input.paths.length === 0 || input.paths.some((fragment) => file.includes(fragment))) &&
      (input.projects.length === 0 || input.projects.includes(project))
    // Run the known failure on its own worker alongside the selected files.
    const canaryRun = yield* Effect.forkChild(TestRunner.run([canary]))

    // Only check full coverage when selection is at file granularity.
    const narrowsTests = Option.isSome(input.name) || input.tags.length > 0 || input.excludeTags.length > 0 ||
      input.ids.length > 0 || Option.isSome(input.bail) || Option.isSome(input.rerun)
    const started = new Set<string>()
    const ended = new Set<string>()
    let run: TestReport.Run<TestAnnotation.Encoded> = TestReport.empty
    const onEvent = (event: TestEvent.RunEvent) =>
      Effect.sync(() => {
        run = TestReport.update(run, event)
        if (event._tag === "FileStarted") started.add(event.id)
        if (event._tag === "FileEnded") ended.add(event.id)
      })

    const exit = yield* Effect.exit(TestCommand.run(config, { ...options, onEvent }))
    writeDurations(run)
    const canarySummary = TestReport.summarize(yield* Fiber.join(canaryRun))
    if (canarySummary.passed !== 1 || canarySummary.failed !== 1) {
      problems.push(
        `the canary should have 1 passed and 1 failed test, but has ${canarySummary.passed} passed and ` +
          `${canarySummary.failed} failed`
      )
    }
    // a wrong argument, or an interrupt, ends here: there is no run to check
    const failed = Option.getOrUndefined(Exit.findErrorOption(exit))
    if (Exit.isFailure(exit) && !(failed instanceof TestCommand.TestsFailedError)) return yield* exit

    if (narrowsTests) {
      console.error("canaries: only the fixture is checked, as the arguments select tests within files")
    } else {
      // Use the independent glob for coverage and the same root-relative keys as TestConfig.
      const expected = paths.filter(kept).map((file) => ({ id: `${root}${file}`, file: file.split(sep).join("/") }))
      const selected = options.shard === undefined ? expected : TestRunner.shard(expected, options.shard)
      for (const { file, id } of selected) {
        if (!started.has(id) || !ended.has(id)) problems.push(`${file} did not start and end`)
      }
      const summary = TestReport.summarize(run)
      if (summary.skipped > 0) problems.push(`${summary.skipped} selected tests did not run`)
      if (run.files.length > 0 && summary.passed === 0) problems.push("no test passed")
    }

    // what files left open when they ended: warnings, recorded on their root suite
    for (const file of run.files) {
      if (file.root?._tag !== "Suite") continue
      const leaks = yield* decodeLeaks(file.root.annotations)
      if (leaks.resources.length > 0) {
        console.error(`! ${file.file ?? file.id}: ${TestAnnotation.leaks.render!(leaks)}`)
      }
    }
    for (const problem of problems) console.error(`✗ canary: ${problem}`)

    if (Exit.isFailure(exit)) return yield* exit
    if (problems.length > 0) return yield* new CanaryError()
  }, (effect, input) => Effect.provide(effect, workersOn(input.workers)))
)

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  readonly version: string
}

const mcp = Command.make(
  "mcp",
  {
    workers: Flag.Literals("workers", ["processes", "threads"]).pipe(
      Flag.withDescription("Workers with isolated stdout for the MCP protocol"),
      Flag.withDefault("processes")
    ),
    maxWorkers: Flag.Int("max-workers").pipe(
      Flag.filter((n) => Number.isSafeInteger(n) && n > 0, () => "Expected a positive integer"),
      Flag.withDescription("How many workers run at once"),
      Flag.optional
    )
  },
  (input) =>
    Effect.suspend(() => {
      return Layer.launch(
        TestMcp.layerStdio(config, {
          root,
          maxWorkers: Option.getOrUndefined(input.maxWorkers),
          version
        })
      ).pipe(Effect.provide([workersOn(input.workers, true), TestStore.layerMemory()]))
    })
).pipe(Command.withDescription("Serves the files as an MCP server over stdio"))

Command.run(command.pipe(Command.withSubcommands([mcp])), { version }).pipe(
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain
)
