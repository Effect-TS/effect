import { NodeFileSystem, NodePath } from "@effect/platform-node"
import * as NodeTestWorker from "@effect/platform-node/NodeTestWorker"
import {
  ConfigProvider,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Path,
  PathFilter,
  PlatformError,
  Runtime,
  Schema,
  Stdio,
  Stream,
  Terminal
} from "effect"
import { Command, Flag, TerminalCapabilities } from "effect/cli"
import { Xml } from "effect/encoding"
import { ChildProcessSpawner } from "effect/process"
import { Assert, Test, TestConsole, TestSnapshot } from "effect/testing"
import {
  TestCommand,
  TestConfig,
  TestDiscovery,
  TestEvent,
  TestExecutor,
  TestLoader,
  TestRegression,
  TestReport,
  TestReporter,
  TestRpc,
  TestRunner,
  TestStore
} from "effect/testing/runner"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("./fixtures/", import.meta.url))

const config = TestConfig.make({
  projects: [
    { name: "math", files: "math-specs.ts" },
    { name: "reporter", files: "reporter/**/*.ts" }
  ]
})

// The fixtures as a file system: `glob` lists them, and written files are kept in `written`
const makeFileSystem = (written: Map<string, string>) =>
  FileSystem.layerNoop({
    glob: (input, options) =>
      Effect.sync(() => {
        const filter = PathFilter.fromInput(input)
        const prefix = `${(options?.root ?? "/").replace(/\/+$/, "")}/`
        return ["math-specs.ts", "reporter/specs.ts"]
          .map((file) => `${root}${file}`)
          .filter((file) => file.startsWith(prefix) && !PathFilter.excludes(filter, file.slice(prefix.length)))
          .map((file) => file.slice(prefix.length))
      }),
    writeFileString: (path, data, options) =>
      Effect.sync(() => {
        written.set(path, options?.flag === "a" ? `${written.get(path) ?? ""}${data}` : data)
      }),
    readFileString: (path) =>
      written.has(path)
        ? Effect.succeed(written.get(path)!)
        : Effect.fail(
          PlatformError.systemError({
            _tag: "NotFound",
            module: "FileSystem",
            method: "readFileString",
            pathOrDescriptor: path
          })
        )
  })

const written = new Map<string, string>()

// The output is not a terminal, whatever this process's is
const capabilities = (terminal: boolean) =>
  Layer.succeed(TerminalCapabilities.TerminalCapabilities, {
    canColor: terminal,
    canAnimate: terminal,
    canPrompt: false
  })

const services = Layer.mergeAll(
  makeFileSystem(written),
  Path.layer,
  TestRpc.layerWorkersInProcess(),
  TestStore.layerMemory(),
  capabilities(false)
)

const jsonlServices = Layer.merge(
  services,
  NodeTestWorker.layerProcesses(new URL("./fixtures/workers/entry.ts", import.meta.url))
)

const run = (options: Omit<TestCommand.Options, "root">) =>
  TestCommand.run(config, { root, ...options }).pipe(
    Effect.provide(options.format === "jsonl" ? jsonlServices : services)
  )

// What a run printed to the console, as one text
const printed = Effect.map(TestConsole.logLines, (lines) => lines.map(String).join("\n"))

// A terminal, of 80 by 24 by default, that keeps what is displayed on it
const makeTerminal = (displayed: Array<string>, columns = 80, rows = 24) =>
  Terminal.make({
    columns: Effect.succeed(columns),
    rows: Effect.succeed(rows),
    size: Effect.die("unused"),
    readInput: Effect.die("unused"),
    readLine: Effect.die("unused"),
    display: (text) => Effect.sync(() => void displayed.push(text))
  })

const readReport = (file: string) =>
  Schema.decodeUnknownEffect(Schema.toCodecJson(TestReport.Run))(JSON.parse(written.get(file)!))

const exitCodeOf = (error: TestCommand.TestsFailedError | TestCommand.UsageError) => error[Runtime.errorExitCode]

const filesOf = (run: TestReport.Run<unknown>) => run.files.map((file) => file.file)

// The labels of the tests a run selected, sorted
const selected = (run: TestReport.Run<unknown>) =>
  TestReport.tests(run).filter((test) => test.status !== "excluded").map((test) => test.labels.join(" › ")).sort()

const environment = Layer.mergeAll(
  Stdio.layerTest({}),
  Layer.succeed(Terminal.Terminal, makeTerminal([])),
  Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, ChildProcessSpawner.make(() => Effect.die("unused")))
)

// The command, run with these arguments
const cli = (args: ReadonlyArray<string>) =>
  Command.runWith(TestCommand.make(config, { root }), { version: "0" })(args).pipe(
    Effect.provide(Layer.merge(args.includes("jsonl") ? jsonlServices : services, environment))
  )

// A configuration of the files `writes` names, each with one test that
// passes, or fails for the files in `failing`, on workers that write what
// `writes` gives for the file while it runs
const outputConfig = (
  writes: Record<string, ReadonlyArray<{ readonly stream: "stdout" | "stderr"; readonly text: string }>>,
  failing: ReadonlyArray<string> = []
) => {
  const codecFor = Schema.toCodecJson
  const workers = Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      isolatedOutput: true,
      capacity: 1,
      spawn: (_loader, _snapshots, options) =>
        Effect.succeed(TestRpc.Client.of({
          codecFor,
          Run: ({ module, options: runOptions }) =>
            Stream.unwrap(Effect.as(
              Effect.forEach(
                writes[module.url.slice(root.length)],
                (output) => options?.onOutput?.(output) ?? Effect.void,
                { discard: true }
              ),
              Stream.mapEffect(
                TestExecutor.stream(
                  Test.root(module.url)([
                    failing.includes(module.url.slice(root.length))
                      ? Test.test("fails")(Effect.die("boom"))
                      : Test.test("passes")(Effect.void)
                  ]),
                  runOptions
                ),
                (event) => Effect.orDie(TestEvent.serializeEvent(event, codecFor))
              )
            ))
        }))
    })
  )
  const entries = Object.keys(writes).map((file) => ({ id: `${root}${file}`, file: `${root}${file}` }))
  return TestConfig.make({
    projects: [{ name: "output", discover: TestDiscovery.make(() => Effect.succeed(entries)), workers }]
  })
}

export default Test.root("TestCommand")(function*() {
  yield* Test.test("paths keep the files whose path contains one of them")(function*() {
    const result = yield* run({ paths: ["math"], name: "adds" })
    Assert.equals(filesOf(result), ["math-specs.ts"])
  })

  yield* Test.test("projects keep the files of those projects")(function*() {
    const result = yield* run({ projects: ["math"], name: "adds" })
    Assert.equals(result.files.map((file) => file.project), ["math"])
  })

  yield* Test.test("a project that does not exist is a usage error, exiting with 2")(function*() {
    const error = yield* Effect.flip(run({ projects: ["nope"] }))
    Assert.instanceOf(error, TestCommand.UsageError)
    Assert.includes(error.message, `there is no project named "nope"`)
    Assert.includes(error.message, "math, reporter")
    Assert.strictEquals(exitCodeOf(error), 2)
  })

  yield* Test.test("a run where no file matched, or no test was selected, is a usage error")(function*() {
    const noFile = yield* Effect.flip(run({ paths: ["nothing"] }))
    const noTest = yield* Effect.flip(run({ name: "no such test" }))
    Assert.includes(noFile.message, "no test file matched")
    Assert.includes(noFile.message, "math (math-specs.ts)")
    Assert.strictEquals(noTest.message, "no test was selected")
    Assert.equals([exitCodeOf(noFile), exitCodeOf(noTest)], [2, 2])
  })

  yield* Test.test("ids select tests in every file, as a failure prints them")(function*() {
    const first = yield* run({ paths: ["math"], name: "adds" })
    const adds = Assert.present(TestReport.test(first.files[0], ["addition", "adds"]))
    const result = yield* run({ ids: [adds.id] })
    const summary = TestReport.summarize(result)
    Assert.equals([summary.passed, summary.failed], [1, 0])
  })

  yield* Test.test("a failure fails with TestsFailedError, exiting with 1")(function*() {
    const error = yield* Effect.flip(run({ paths: ["math"] }))
    Assert.instanceOf(error, TestCommand.TestsFailedError)
    Assert.strictEquals(error.failed, 1)
    Assert.strictEquals(exitCodeOf(error), 1)
  })

  yield* Test.test(
    "plain prints the header, each file, each failure between rules with its rerun line, then the counts, with no escapes"
  )(
    function*() {
      yield* Effect.flip(run({ paths: ["reporter"], name: "fails" }))
      const text = yield* printed
      Assert.notIncludes(text, "\x1b")
      Assert.startsWith(text, ` RUN  ${root.replace(/\/$/, "")} · 1 file\n\n`)
      const file = text.indexOf(" ✗ reporter/specs.ts (2 tests | 2 failed)")
      const opening = text.indexOf(`\n${TestReporter.rule("Failed Tests 2", { align: "centre" })}\n`)
      const blocks = text.split("\n\n").filter((block) => block.startsWith(" FAIL  reporter/specs.ts > reporter > "))
      Assert.isTrue(file >= 0 && file < opening && opening < text.indexOf(blocks[0]))
      Assert.strictEquals(blocks.length, 2)
      blocks.forEach((block, index) => {
        const lines = block.split("\n")
        Assert.match(lines.at(-2) ?? "", /^ {3}rerun: --file reporter\/specs\.ts /)
        Assert.strictEquals(lines.at(-1), TestReporter.rule(`[${index + 1}/2]`, { align: "end" }))
      })
      Assert.match(
        text,
        /\n\n Test Files {2}1 failed \(1\)\n {6}Tests {2}2 failed \| 0 passed \(2\)\n {3}Start at {2}\d\d:\d\d:\d\d\n {3}Duration {2}\S+$/
      )
    }
  )

  yield* Test.test("--file selects an exact path while positional arguments match fragments")(function*() {
    const cfg = outputConfig({ "law.ts": [], "sub/law.ts": [] })
    const command = Command.runWith(TestCommand.make(cfg, { root }), { version: "0" })
    const runFiles = (args: ReadonlyArray<string>, report: string) =>
      command([...args, "--report", report]).pipe(
        Effect.provide(Layer.merge(services, environment)),
        Effect.andThen(() => Effect.map(readReport(report), filesOf))
      )
    Assert.equals(yield* runFiles(["--file", "law.ts"], "/out/exact.json"), ["law.ts"])
    Assert.equals(yield* runFiles(["law.ts"], "/out/fragment.json"), ["law.ts", "sub/law.ts"])
  })

  yield* Test.test("the arguments of a rerun line select the test that failed")(function*() {
    yield* Effect.flip(run({ paths: ["math"] }))
    const line = Assert.present((yield* printed).split("\n").find((line) => line.startsWith("   rerun: ")))
    // nothing in it needs quoting, so its words are split by spaces
    const words = line.slice("   rerun: ".length)
    Assert.notMatch(words, /['"\\]/)
    const args = words.split(" ")
    yield* Effect.flip(cli([...args, "--report", "/out/rerun-line.json"]))
    Assert.equals(selected(yield* readReport("/out/rerun-line.json")), ["divides by zero"])
  })

  yield* Test.test("live draws on the terminal, coloured, and prints nothing to the console")(function*() {
    const displayed: Array<string> = []
    yield* Effect.flip(
      TestCommand.run(config, { root, paths: ["math"] }).pipe(
        Effect.provide(Layer.merge(services, capabilities(true))),
        Effect.provideService(Terminal.Terminal, makeTerminal(displayed))
      )
    )
    Assert.equals(yield* TestConsole.logLines, [])
    const text = displayed.join("")
    Assert.includes(text, "\x1b[46m\x1b[30m RUN \x1b[39m\x1b[49m")
    Assert.includes(text, " \x1b[31m✗\x1b[39m math-specs.ts ")
    // the rules are as wide as the terminal
    Assert.includes(text, `\x1b[31m${TestReporter.rule("Failed Test 1", { align: "centre", columns: 80 })}\x1b[39m`)
    Assert.includes(
      text,
      "\x1b[41m\x1b[30m FAIL \x1b[39m\x1b[49m math-specs.ts\x1b[2m >\x1b[22m \x1b[1mdivides by zero"
    )
    // the cursor is hidden while a frame is drawn, and shown again at the end
    Assert.greaterThan(text.lastIndexOf("\x1b[?25h"), text.lastIndexOf("\x1b[?25l"))
    Assert.includes(text, "rerun: --file math-specs.ts --project math --id ")
  })

  yield* Test.test("live erases exactly the frame it drew, which fits the terminal at any size")(function*() {
    for (const [columns, rows] of [[80, 24], [40, 8], [20, 4]]) {
      const displayed: Array<string> = []
      yield* Effect.flip(
        TestCommand.run(config, { root }).pipe(
          Effect.provide(Layer.merge(services, capabilities(true))),
          Effect.provideService(Terminal.Terminal, makeTerminal(displayed, columns, rows))
        )
      )
      // oxlint-disable-next-line no-control-regex
      const strip = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
      const writes = displayed.map((text) => text.slice("\x1b[?2026h".length, -"\x1b[?2026l".length))
      // oxlint-disable-next-line no-control-regex
      const erased = writes.map((text) => Number(/^\x1b\[(\d+)F\x1b\[J/.exec(text)?.[1] ?? 0))
      writes.forEach((text, index) => {
        // the frame is the last lines of a write, as many as the next write erases
        const lines = strip(text).split("\n").slice(0, -1)
        const frame = lines.slice(lines.length - (erased[index + 1] ?? 0))
        Assert.lessThan(frame.length, rows, `a frame of ${frame.length} lines at ${columns}x${rows}`)
        Assert.isTrue(frame.every((line) => line.length < columns), `a line too wide at ${columns}x${rows}`)
        if (frame.length > 0) {
          Assert.match(frame.at(-1)!, /^ {3}Duration|^ {6}Tests|^ Test Files/)
          Assert.match(frame[0], /^ (❯|…|Test Files| {5}Tests)/)
          // without `tree`, the files running are one line each
          const body = frame.slice(0, Math.max(0, frame.indexOf("")))
          Assert.isTrue(body.every((line) => /^ (❯|…)/.test(line)), `a line of a tree in ${body.join("\n")}`)
        }
      })
    }
  })

  yield* Test.test("onEvent sees every event of the run")(function*() {
    const events: Array<TestEvent.RunEvent> = []
    const result = yield* run({
      paths: ["math"],
      name: "adds",
      onEvent: (event) => Effect.sync(() => events.push(event))
    })
    Assert.strictEquals(events[0]?._tag, "RunStarted")
    Assert.strictEquals(events.at(-1)?._tag, "RunEnded")
    Assert.equals(
      TestReport.summarize(events.reduce(TestReport.update, TestReport.empty)),
      TestReport.summarize(result)
    )
  })

  yield* Test.test("an interrupted run prints what failed until then, interrupted and the counts, and its report")(
    function*() {
      const exit = yield* Effect.exit(run({
        paths: ["math"],
        report: "/out/interrupted.json",
        onEvent: (event) => event._tag === "FileEnded" ? Effect.interrupt : Effect.void
      }))
      Assert.isTrue(Exit.hasInterrupts(exit))
      Assert.match(
        yield* printed,
        /\n FAIL {2}math-specs\.ts > divides by zero\n[^]*\ninterrupted\n\n Test Files {2}1 failed \(1\)\n {6}Tests {2}1 failed \| 1 passed \(2\)\n/
      )
      Assert.strictEquals((yield* readReport("/out/interrupted.json")).status, "stopped")
    }
  )

  yield* Test.test("flags and options make a command of one's own")(function*() {
    const command = Command.make(
      "custom",
      { ...TestCommand.flags, adds: Flag.Boolean("adds") },
      Effect.fnUntraced(function*(input) {
        const options = yield* TestCommand.options(input, { root })
        yield* TestCommand.run(config, { ...options, name: input.adds ? "adds" : options.name })
      })
    )
    yield* Command.runWith(command, { version: "0" })(["math", "--adds", "--report", "/out/custom.json"]).pipe(
      Effect.provide(Layer.merge(services, environment))
    )
    Assert.equals(selected(yield* readReport("/out/custom.json")), ["addition › adds"])
  })

  yield* Test.test("a flaky test does not fail the run")(function*() {
    const result = yield* run({ paths: ["reporter"], name: "passes on its retry" })
    Assert.strictEquals(TestReport.summarize(result).flaky, 1)
  })

  yield* Test.test("the seed reaches every test, and the report holds the run as JSON")(function*() {
    yield* Effect.flip(run({ paths: ["reporter"], name: "draws and fails", seed: 1234, report: "/out/seed.json" }))
    const report = yield* readReport("/out/seed.json")
    const drawn = Assert.present(TestReport.test(report.files[0], ["reporter", "draws and fails"]))
    Assert.strictEquals(TestReport.seedOf(drawn), 1234)
  })

  yield* Test.test("jsonl rejects a shared project before emitting any events")(function*() {
    const shared = TestConfig.make({
      projects: [{ name: "shared", files: "math-specs.ts", workers: TestRpc.layerWorkersInProcess() }]
    })
    const error = yield* TestCommand.run(shared, { root, format: "jsonl" }).pipe(
      Effect.provide(jsonlServices),
      Effect.flip
    )
    Assert.instanceOf(error, TestCommand.UsageError)
    Assert.includes(error.message, "isolated worker output")
    Assert.equals(yield* TestConsole.logLines, [])
  })

  yield* Test.test({ label: "jsonl worker checks honor the project deadline", timeout: "2 seconds" })(function*() {
    const workers = Layer.effect(TestRunner.Workers, Effect.never)
    const config = TestConfig.make({
      projects: [
        { name: "long", files: "reporter/**/*.ts", timeout: "1 minute", workers },
        { name: "stalled", files: "math-specs.ts", timeout: "30 millis", workers }
      ]
    })
    const error = yield* TestCommand.run(config, { root, format: "jsonl" }).pipe(
      Effect.provide(jsonlServices),
      Effect.flip
    )
    Assert.instanceOf(error, TestCommand.UsageError)
    Assert.includes(error.message, "stalled")
    Assert.includes(error.message, "timed out")
    Assert.equals(yield* TestConsole.logLines, [])
  })

  yield* Test.test("jsonl checks share worker and loader dependencies for the run")(function*() {
    let acquired = 0
    let released = 0
    const common = Layer.effectDiscard(Effect.acquireRelease(
      Effect.sync(() => ++acquired),
      () =>
        Effect.sync(() => {
          released++
        })
    ))
    const config = TestConfig.make({
      projects: [{
        name: "math",
        files: "math-specs.ts",
        workers: Layer.provide(
          NodeTestWorker.layerProcesses(new URL("./fixtures/workers/entry.ts", import.meta.url)),
          common
        ),
        loader: Layer.provide(Layer.succeed(TestLoader.Loader, TestLoader.native), common)
      }]
    })
    yield* TestCommand.run(config, { root, format: "jsonl", name: "adds" }).pipe(Effect.provide(services))
    Assert.strictEquals(acquired, 1)
    Assert.strictEquals(released, 1)
  })

  yield* Test.test("failure output retains a bounded tail of unterminated worker writes")(function*() {
    const noisy = outputConfig({ "a.ts": [{ stream: "stdout", text: "prefix" + "😃".repeat(20000) + "tail" }] }, [
      "a.ts"
    ])
    yield* TestCommand.run(noisy, { root }).pipe(Effect.provide(services), Effect.flip)
    const text = yield* printed
    Assert.includes(text, "tail")
    Assert.isFalse(text.includes("prefix"))
    Assert.isTrue(text.length < 10000)
  })

  yield* Test.test("jsonl prints each event of the run as a line of JSON, and no text")(function*() {
    yield* run({ paths: ["math"], name: "adds", format: "jsonl" })
    const lines = yield* TestConsole.logLines
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(TestEvent.RunEvent))
    const events = lines.map((line) => decode(JSON.parse(String(line))))
    Assert.hasTag(events[0], "RunStarted")
    Assert.strictEquals(events.at(-1)?._tag, "RunEnded")
  })

  yield* Test.test("makeEffect names the command test, or the name it is given, in its help")(function*() {
    const resolve = Effect.succeed({ config, root })
    const help = (command: ReturnType<typeof TestCommand.makeEffect<never, never>>, args: ReadonlyArray<string>) =>
      Command.runWith(command, { version: "0" })(args).pipe(
        Effect.andThen(printed),
        Effect.provide(Layer.mergeAll(services, environment, TestConsole.layer))
      )
    Assert.includes(yield* help(TestCommand.makeEffect(resolve), ["--help"]), "USAGE\n  test <subcommand>")
    const named = TestCommand.makeEffect(resolve, { name: "etest" })
    Assert.includes(yield* help(named, ["--help"]), "USAGE\n  etest <subcommand>")
    Assert.includes(yield* help(named, ["merge", "--help"]), "USAGE\n  etest merge")
  })

  yield* Test.test("the command reads its options from the command line")(function*() {
    yield* cli(["math", "--name", "adds", "--max-workers", "1", "--report", "/out/command.json"])
    const report = yield* readReport("/out/command.json")
    Assert.equals(filesOf(report), ["math-specs.ts"])
    Assert.strictEquals(TestReport.summarize(report).passed, 1)
  })

  yield* Test.test("a rerun runs only what failed in an earlier run")(function*() {
    yield* Effect.flip(run({ paths: ["reporter"], report: "/out/first.json" }))
    const rerun = yield* readReport("/out/first.json")
    yield* Effect.flip(run({ rerun, report: "/out/rerun.json" }))
    const report = yield* readReport("/out/rerun.json")
    Assert.equals(selected(report), [
      "reporter › broken cleanup › passes before it",
      "reporter › draws and fails",
      "reporter › fails every attempt"
    ])
  })

  yield* Test.test("--rerun reads the run a file written by --report holds")(function*() {
    yield* Effect.flip(cli(["reporter", "--report", "/out/cli-first.json"]))
    yield* Effect.flip(cli(["--rerun", "/out/cli-first.json", "--report", "/out/cli-rerun.json"]))
    Assert.strictEquals(selected(yield* readReport("/out/cli-rerun.json")).length, 3)
  })

  yield* Test.test("a rerun of a run where nothing failed is a usage error")(function*() {
    yield* run({ paths: ["math"], name: "adds", report: "/out/passed.json" })
    const error = yield* Effect.flip(run({ rerun: yield* readReport("/out/passed.json") }))
    Assert.includes(error.message, "nothing failed")
    Assert.strictEquals(exitCodeOf(error), 2)
  })

  // The test cases of a JUnit file that was written, as `[name, what it holds]`
  const junitCases = (file: string) =>
    Effect.map(
      Stream.make(written.get(file)!).pipe(
        Stream.pipeThroughChannel(Xml.decodeString()),
        Stream.pipeThroughChannel(Xml.elements(["testsuites", "testsuite", "testcase"])),
        Stream.runCollect
      ),
      (cases) =>
        cases.map((element) => [
          element.attributes.name,
          element.children.flatMap((child) => typeof child === "string" ? [] : [child.name]).join()
        ])
    )

  // The environment of a GitHub Actions job, whose checkout is the package
  const github = (environment: Record<string, string>) =>
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(environment))
  const workspace = fileURLToPath(new URL("../../", import.meta.url))

  yield* Test.suite("shards and merge")(function*() {
    yield* Test.test("--shard runs one shard of the files, and the header says which")(function*() {
      yield* Effect.flip(cli(["--shard", "1/2", "--report", "/out/shard-1.json"]))
      const header = (yield* printed).split("\n")[0]
      Assert.includes(header, "1 file · shard 1/2")
      yield* Effect.flip(cli(["--shard", "2/2", "--report", "/out/shard-2.json"]))
      const shards = [yield* readReport("/out/shard-1.json"), yield* readReport("/out/shard-2.json")]
      Assert.sameMembers(shards.flatMap(filesOf), ["math-specs.ts", "reporter/specs.ts"])
    })

    const malformed = ["2", "0/2", "3/2", "1/0", "a/b", "1/2/3", "1.5/2"]
    for (const value of malformed) {
      yield* Test.test(`--shard ${value} is a usage error, exiting with 2`)(function*() {
        const error = yield* Effect.flip(cli(["--shard", value]))
        Assert.instanceOf(error, TestCommand.UsageError)
        Assert.includes(error.message, "--shard takes <index>/<count>")
        Assert.strictEquals(exitCodeOf(error), 2)
      })
    }

    yield* Test.test("GitHub distinguishes an empty selection within a shard")(function*() {
      const summary = "/out/partial.md"
      yield* cli(["--name", "absent", "--shard", "1/2", "--github"]).pipe(
        github({ GITHUB_STEP_SUMMARY: summary })
      )
      Assert.includes(Assert.present(written.get(summary)), "Empty shard")
    })

    yield* Test.test("a shard with no files says so, writes an empty run that ended, and succeeds")(function*() {
      // one file in two shards: the first has it
      yield* cli(["math", "--name", "adds", "--shard", "2/2", "--report", "/out/shard-empty.json"])
      Assert.strictEquals(yield* printed, "shard 2/2 has no files")
      const report = yield* readReport("/out/shard-empty.json")
      Assert.equals([report.status, report.files.length], ["ended", 0])
    })

    yield* Test.test("merge prints the failures and counts of the runs together, exits with 1, and writes --report")(
      function*() {
        yield* Effect.flip(cli(["math", "--report", "/out/merge-a.json"]))
        yield* Effect.flip(cli(["reporter", "--report", "/out/merge-b.json"]))
        const a = yield* readReport("/out/merge-a.json")
        const b = yield* readReport("/out/merge-b.json")
        const before = (yield* TestConsole.logLines).length
        const error = yield* Effect.flip(
          cli(["merge", "/out/merge-a.json", "/out/merge-b.json", "--report", "/out/merged.json"])
        )
        Assert.instanceOf(error, TestCommand.TestsFailedError)
        Assert.strictEquals(exitCodeOf(error), 1)
        const merged = yield* readReport("/out/merged.json")
        Assert.equals(filesOf(merged), ["math-specs.ts", "reporter/specs.ts"])
        const sources = TestReport.sourceRuns(merged)
        Assert.equals(sources, [a, b])
        Assert.equals(sources.map(filesOf), [["math-specs.ts"], ["reporter/specs.ts"]])
        Assert.equals(sources.map((source) => source.annotations), [a.annotations, b.annotations])
        Assert.equals(sources.map((source) => source.files[0].job), [0, 0])
        const failed = TestReport.summarize(a).failed + TestReport.summarize(b).failed
        Assert.strictEquals(error.failed, failed)
        const text = (yield* TestConsole.logLines).slice(before).map(String).join("\n")
        Assert.includes(text, `Failed Tests ${failed}`)
        Assert.includes(text, TestReporter.summary(merged))
      }
    )

    yield* Test.test("merge of runs where nothing failed succeeds")(function*() {
      yield* cli(["math", "--name", "adds", "--report", "/out/merge-passed.json"])
      yield* cli(["merge", "/out/merge-passed.json"])
    })

    yield* Test.test("merge cannot turn an empty selection into a passing run")(function*() {
      const path = "/out/no-selection.json"
      yield* Effect.flip(cli(["reporter", "--name", "does-not-exist", "--report", path]))
      Assert.instanceOf(yield* Effect.flip(cli(["merge", path])), TestCommand.UsageError)
      const other = "/out/other-passing.json"
      yield* cli(["math", "--name", "adds", "--report", other])
      for (const inputs of [[path, other], [other, path]]) {
        const error = yield* Effect.flip(cli(["merge", ...inputs, "--junit", "/out/no-selection.xml"]))
        Assert.instanceOf(error, TestCommand.UsageError)
        Assert.isFalse(written.has("/out/no-selection.xml"))
      }
    })

    yield* Test.test("worker and failure limits must be positive integers")(function*() {
      for (const flag of ["--max-workers", "--bail"]) {
        const error = yield* Effect.flip(cli(["math", "--name", "adds", flag, "0"]))
        Assert.instanceOf(error, TestCommand.UsageError)
        Assert.includes(error.message, "positive integer")
      }
    })

    yield* Test.test("merge rejects incomplete or overlapping inputs before writing outputs")(function*() {
      const a = "/out/full.json"
      const b = "/out/subset.json"
      yield* Effect.flip(cli(["math", "--report", a]))
      yield* cli(["math", "--name", "adds", "--report", b])
      for (const inputs of [[a, b], [b, a], [b, b]]) {
        const error = yield* Effect.flip(cli(["merge", ...inputs, "--report", "/out/invalid.json"]))
        Assert.instanceOf(error, TestCommand.UsageError)
        Assert.strictEquals(exitCodeOf(error), 2)
        Assert.isFalse(written.has("/out/invalid.json"))
      }
      for (const status of ["running", "stopped", "queued"]) {
        written.set(a, JSON.stringify({ ...TestReport.empty, status }))
        Assert.instanceOf(yield* Effect.flip(cli(["merge", a])), TestCommand.UsageError)
      }
    })

    yield* Test.test("merge keeps sibling modules within a shard and their original source positions")(function*() {
      const project = outputConfig({ a: [], b: [] }).projects[0]
      const discover = TestDiscovery.make(() =>
        Effect.succeed(
          ["a", "b"].map((id) => ({ id: root + id, file: root + "guide.md" }))
        )
      )
      const input = TestConfig.make({ projects: [{ ...project, discover }] })
      const reports = ["/out/modules-1.json", "/out/modules-2.json"]
      for (const [i, report] of reports.entries()) {
        yield* TestCommand.run(input, { root, report, shard: { index: i + 1, count: 2 } }).pipe(
          Effect.provide(services)
        )
      }
      const out = "/out/modules-merged.json"
      yield* cli(["merge", ...reports, "--report", out])
      const merged = yield* readReport(out)
      Assert.equals(merged.files.map((file) => [file.job, file.id]), [[0, root + "a"], [1, root + "b"]])
      Assert.equals(TestReport.sourceRuns(merged), yield* Effect.forEach(reports, readReport))
    })

    yield* Test.test("merge requires each shard once, retains source traces and permits an empty shard")(function*() {
      const a = "/out/matrix-a.json"
      const b = "/out/matrix-b.json"
      const out = "/out/matrix.json"
      for (const [index, path] of [[1, a], [2, b]] as const) {
        yield* cli(["math", "--name", "adds", "--shard", `${index}/2`, "--report", path])
      }
      for (const inputs of [[a], [b, b]]) {
        Assert.instanceOf(yield* Effect.flip(cli(["merge", ...inputs])), TestCommand.UsageError)
      }
      yield* cli(["merge", b, a, "--report", out])
      const combined = yield* readReport(out)
      Assert.equals(combined.sources?.map((source) => source.jobs), [[], [0]])
      Assert.equals(combined.sources?.[1].annotations, (yield* readReport(a)).annotations)
      yield* cli(["math", "--name", "different", "--shard", "2/2", "--report", b])
      Assert.instanceOf(yield* Effect.flip(cli(["merge", a, b])), TestCommand.UsageError)
    })

    yield* Test.test("merge of a file that cannot be read, or holds no run, exits with 2")(function*() {
      written.set("/out/not-a-run.json", "{}")
      for (const file of ["/out/missing.json", "/out/not-a-run.json"]) {
        const error = yield* Effect.flip(cli(["merge", file]))
        Assert.instanceOf(error, TestCommand.UsageError)
        Assert.strictEquals(exitCodeOf(error), 2)
      }
    })

    yield* Test.test("merge --junit writes the cases of every shard as JUnit XML, also when the merged run failed")(
      function*() {
        yield* cli(["math", "--name", "adds", "--report", "/out/junit-a.json"])
        yield* Effect.flip(cli(["reporter", "--name", "fails every attempt", "--report", "/out/junit-b.json"]))
        const error = yield* Effect.flip(
          cli(["merge", "/out/junit-a.json", "/out/junit-b.json", "--junit", "/out/merged.xml"])
        )
        Assert.instanceOf(error, TestCommand.TestsFailedError)
        Assert.equals(yield* junitCases("/out/merged.xml"), [
          ["addition > adds", ""],
          ["reporter > fails every attempt", "failure"]
        ])
      }
    )

    yield* Test.test("merge --github prints the annotations and appends the summary GITHUB_STEP_SUMMARY names")(
      function*() {
        yield* cli(["math", "--name", "adds", "--report", "/out/github-a.json"])
        yield* Effect.flip(cli(["reporter", "--name", "draws and fails", "--report", "/out/github-b.json"]))
        written.set("/out/merge-summary.md", "earlier step\n")
        const before = (yield* TestConsole.logLines).length
        yield* Effect.flip(
          cli(["merge", "/out/github-a.json", "/out/github-b.json", "--github"]).pipe(
            github({ GITHUB_STEP_SUMMARY: "/out/merge-summary.md", GITHUB_WORKSPACE: workspace })
          )
        )
        const lines = (yield* TestConsole.logLines).slice(before).map(String).join("\n").split("\n")
        const errors = lines.filter((line) => line.startsWith("::error "))
        Assert.strictEquals(errors.length, 1)
        Assert.match(
          errors[0],
          /^::error file=test\/testing\/fixtures\/reporter\/specs\.ts,line=\d+,col=\d+,title=reporter\/specs\.ts > reporter > draws and fails::/
        )
        const summary = written.get("/out/merge-summary.md")!
        Assert.startsWith(summary, "earlier step\n")
        Assert.includes(summary, "## ❌ Tests failed")
        Assert.includes(
          summary,
          "#### `reporter/specs.ts > reporter > draws and fails` at `test/testing/fixtures/reporter/specs.ts:"
        )
      }
    )
  })

  yield* Test.test("--junit writes the run as JUnit XML, also when it failed")(function*() {
    yield* cli(["math", "--name", "adds", "--junit", "/out/passed.xml"])
    Assert.equals(yield* junitCases("/out/passed.xml"), [["addition > adds", ""]])
    yield* Effect.flip(cli(["reporter", "--name", "fails every attempt", "--junit", "/out/failed.xml"]))
    Assert.equals(yield* junitCases("/out/failed.xml"), [["reporter > fails every attempt", "failure"]])
  })

  yield* Test.test("--github prints the annotations and appends the summary GITHUB_STEP_SUMMARY names")(function*() {
    written.set("/out/summary.md", "earlier step\n")
    yield* Effect.flip(
      cli(["reporter", "--name", "draws and fails", "--github"]).pipe(
        github({ GITHUB_STEP_SUMMARY: "/out/summary.md", GITHUB_WORKSPACE: workspace })
      )
    )
    const lines = (yield* printed).split("\n")
    const errors = lines.filter((line) => line.startsWith("::error "))
    Assert.strictEquals(errors.length, 1)
    Assert.match(
      errors[0],
      /^::error file=test\/testing\/fixtures\/reporter\/specs\.ts,line=\d+,col=\d+,title=reporter\/specs\.ts > reporter > draws and fails::/
    )
    // the annotations come after the counts
    Assert.greaterThan(lines.indexOf(errors[0]), lines.findIndex((line) => line.startsWith("      Tests  ")))
    const summary = written.get("/out/summary.md")!
    Assert.startsWith(summary, "earlier step\n")
    Assert.includes(summary, "## ❌ Tests failed")
    Assert.includes(
      summary,
      "#### `reporter/specs.ts > reporter > draws and fails` at `test/testing/fixtures/reporter/specs.ts:"
    )
  })

  yield* Test.test("--github without GITHUB_STEP_SUMMARY only prints, and with jsonl to stderr")(function*() {
    yield* Effect.flip(
      cli(["reporter", "--name", "draws and fails", "--github", "--format", "jsonl"]).pipe(
        github({})
      )
    )
    const errors = (yield* TestConsole.errorLines).map(String)
    // without GITHUB_WORKSPACE, paths are relative to the root of the configuration
    const annotations = errors.filter((line) => line.startsWith("::"))
    Assert.strictEquals(annotations.length, 1)
    Assert.match(
      annotations[0],
      /^::error file=reporter\/specs\.ts,line=\d+,col=\d+,title=reporter\/specs\.ts > reporter > draws and fails::/
    )
    Assert.isFalse((yield* TestConsole.logLines).map(String).some((line) => line.startsWith("::")))
  })

  // the lines printed after the header and before the failures and counts, without durations
  const withoutDuration = (line: string) => line.replace(/ \d+(\.\d+)?(ms|s)$/, "")
  const fileLines = Effect.map(printed, (text) => {
    const lines = text.split("\n").slice(2)
    return lines.slice(0, lines.indexOf("")).map((line) => withoutDuration(line).replace(root, ""))
  })

  yield* Test.test("plain prints what a file wrote beneath it, under one header, only when it failed")(function*() {
    const config = outputConfig({
      "a.ts": [{ stream: "stdout", text: "quiet\n" }],
      "b.ts": [
        { stream: "stdout", text: "one\ntw" },
        { stream: "stderr", text: "warning\n" },
        { stream: "stdout", text: "o\nthree" }
      ]
    }, ["b.ts"])
    yield* Effect.flip(TestCommand.run(config, { root, maxWorkers: 1 }).pipe(Effect.provide(services)))
    Assert.equals(yield* fileLines, [
      " ✓ a.ts (1 test)",
      " ✗ b.ts (1 test | 1 failed)",
      "   ✗ b.ts (1 test | 1 failed)",
      "     ✗ fails",
      "output | b.ts",
      "one",
      "warning",
      "two",
      // the rest of a line is a line when its file ends
      "three"
    ])
  })

  yield* Test.test("a split CRLF does not displace the start of a full retained line")(function*() {
    const line = "first" + "x".repeat(4091)
    const noisy = outputConfig({
      "a.ts": [{ stream: "stdout", text: line + "\r" }, { stream: "stdout", text: "\n" }]
    }, ["a.ts"])
    yield* TestCommand.run(noisy, { root }).pipe(Effect.provide(services), Effect.flip)
    Assert.includes(yield* printed, line)
  })

  yield* Test.test("failure output counts discarded empty lines and joins a split final line")(function*() {
    const noisy = outputConfig({
      "a.ts": [
        { stream: "stdout", text: "omitted" },
        { stream: "stdout", text: "\n".repeat(10000) + "last\r" },
        { stream: "stdout", text: "\npart" },
        { stream: "stdout", text: "ial" }
      ]
    }, ["a.ts"])
    yield* TestCommand.run(noisy, { root }).pipe(Effect.provide(services), Effect.flip)
    const text = yield* printed
    Assert.includes(text, "last 50 of 10002 lines")
    Assert.includes(text, "last\npartial")
    Assert.isFalse(text.includes("omitted"))
  })

  yield* Test.test("a failed file that wrote more than 50 lines prints the last 50, with the count")(function*() {
    const text = Array.from({ length: 60 }, (_, index) => `line ${index + 1}\n`).join("")
    const config = outputConfig({ "a.ts": [{ stream: "stdout", text }] }, ["a.ts"])
    yield* Effect.flip(TestCommand.run(config, { root }).pipe(Effect.provide(services)))
    const lines = yield* fileLines
    const header = lines.indexOf("output | a.ts (last 50 of 60 lines)")
    Assert.equals(lines.slice(header + 1), Array.from({ length: 50 }, (_, index) => `line ${index + 11}`))
  })

  yield* Test.test("an interrupted run prints what the file still running wrote, before the failures")(function*() {
    const config = outputConfig({ "a.ts": [{ stream: "stderr", text: "last words\n" }] })
    const exit = yield* Effect.exit(
      TestCommand.run(config, {
        root,
        onEvent: (event) =>
          event._tag === "FileEvent" && event.event._tag === "TestEnded" ? Effect.interrupt : Effect.void
      }).pipe(Effect.provide(services))
    )
    Assert.isTrue(Exit.hasInterrupts(exit))
    Assert.match(yield* printed, /^ RUN {2}[^\n]+\n\n\noutput \| a\.ts\nlast words\n\n[^]*interrupted\n/)
  })

  yield* Test.test("output all prints what workers write by line, under a header each time its source changes")(
    function*() {
      const config = outputConfig({
        "a.ts": [
          { stream: "stdout", text: "one\ntw" },
          { stream: "stdout", text: "o\nthree" },
          { stream: "stderr", text: "warning\n" }
        ],
        "b.ts": [{ stream: "stdout", text: "four\n" }]
      })
      yield* TestCommand.run(config, { root, maxWorkers: 1, output: "all" }).pipe(Effect.provide(services))
      const lines = (yield* printed).split("\n").slice(2)
      const end = lines.findIndex((line) => line === "")
      Assert.equals(lines.slice(0, end).map(withoutDuration), [
        "stdout | a.ts",
        "one",
        "two",
        "stderr | a.ts",
        "warning",
        // the rest of a line is printed when its file ends
        "stdout | a.ts",
        "three",
        " ✓ a.ts (1 test)",
        "stdout | b.ts",
        "four",
        " ✓ b.ts (1 test)"
      ])
    }
  )

  yield* Test.test("jsonl writes what workers write to stderr, and only JSON to stdout")(function*() {
    const config = outputConfig({ "a.ts": [{ stream: "stdout", text: "one\ntwo" }] })
    yield* TestCommand.run(config, { root, format: "jsonl" }).pipe(Effect.provide(services))
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(TestEvent.RunEvent))
    Assert.greaterThan((yield* TestConsole.logLines).map((line) => decode(JSON.parse(String(line)))).length, 0)
    Assert.equals((yield* TestConsole.errorLines).map(String), ["one", "two"])
  })

  yield* Test.test({
    label: "--save-regressions preserves each test behind a grouped failure",
    layer: Layer.mergeAll(
      NodeFileSystem.layer,
      NodePath.layer,
      TestRpc.layerWorkersInProcess(),
      TestStore.layerMemory(),
      capabilities(false)
    )
  })(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped()
    const id = path.join(root, "grouped-laws.ts")
    const config = TestConfig.make({
      projects: [{
        name: "laws",
        discover: TestDiscovery.make(() => Effect.succeed([{ id, file: path.join(dir, "laws.ts") }])),
        regressions: { directory: "cases" }
      }]
    })
    const report = path.join(dir, "report.json")
    const run = (options: Omit<TestCommand.Options, "root">) =>
      Effect.flip(TestCommand.run(config, { ...options, root: dir, report }))
    Assert.instanceOf(yield* run({ saveRegressions: true }), TestCommand.TestsFailedError)
    const saved = yield* TestRegression.load({ root: dir, project: "laws", directory: "cases" })
    Assert.equals(
      saved.map((item) => item.id).sort(),
      ["first", "second"].map((name) => TestExecutor.idOf([name])).sort()
    )
    for (const item of saved) {
      Assert.instanceOf(yield* run({ ids: [item.id] }), TestCommand.TestsFailedError)
      const result = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(TestReport.Run))(
        JSON.parse(yield* fs.readFileString(report))
      )
      const failures = TestReport.digest(result).failures
      Assert.equals(failures.map((failure) => failure.id), [item.id])
      Assert.present(failures[0].error.regression)
    }
  })

  yield* Test.test({
    label: "--update-snapshots updates baselines and plain output warns about obsolete snapshots without failing",
    layer: Layer.merge(NodeFileSystem.layer, NodePath.layer)
  })(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const codecFor = Schema.toCodecJson

    yield* Effect.scoped(Effect.gen(function*() {
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-test-cmd-snaps-" })
      const specFile = path.join(dir, "snap.test.ts")

      let current = "v1"
      let includeSecond = true
      const spec = Test.root("cmd-snaps")(function*() {
        yield* Test.test("first")(function*() {
          yield* TestSnapshot.check(current)
        })
        yield* Test.test("second")(function*() {
          if (includeSecond) {
            yield* TestSnapshot.check("second-value")
          }
        })
      })

      const snapWorkers = Layer.succeed(
        TestRunner.Workers,
        TestRunner.Workers.of({
          isolatedOutput: true,
          capacity: 2,
          spawn: (_loader, snapshots) =>
            Effect.succeed(TestRpc.Client.of({
              codecFor,
              Run: ({ job, options }) => {
                const store = job !== undefined ? snapshots?.(job) : undefined
                const events = TestExecutor.stream(spec, options)
                const withSnapshots = store !== undefined
                  ? Stream.provideService(events, TestSnapshot.Store, store)
                  : events
                return withSnapshots.pipe(
                  Stream.mapEffect((event) => Effect.orDie(TestEvent.serializeEvent(event, codecFor)))
                )
              }
            }))
        })
      )

      const snapConfig = TestConfig.make({
        projects: [{
          name: "snaps",
          discover: TestDiscovery.make(() => Effect.succeed([{ id: specFile, file: specFile }])),
          workers: snapWorkers
        }]
      })

      const snapEnv = Layer.mergeAll(
        Layer.succeed(FileSystem.FileSystem, fs),
        Layer.succeed(Path.Path, path),
        snapWorkers,
        TestStore.layerMemory(),
        capabilities(false),
        environment
      )

      const runCli = (args: ReadonlyArray<string>) =>
        Command.runWith(TestCommand.make(snapConfig, { root: dir }), { version: "0" })(args).pipe(
          Effect.provide(snapEnv)
        )

      // Default mode ("none") fails on missing snapshots
      const missingErr = yield* Effect.flip(runCli([]))
      Assert.instanceOf(missingErr, TestCommand.TestsFailedError)

      // --update-snapshots new writes missing baselines
      yield* runCli(["--update-snapshots", "new"])
      const snapPath = path.join(dir, "__snapshots__", "snap.test.ts.snap")
      Assert.isTrue(yield* fs.exists(snapPath))

      // Subsequent default run passes
      yield* TestCommand.run(snapConfig, { root: dir }).pipe(Effect.provide(snapEnv))

      // Mutate output -> updateSnapshots: "new" fails, --update-snapshots all updates it
      current = "v2"
      const mismatchErr = yield* Effect.flip(
        TestCommand.run(snapConfig, { root: dir, updateSnapshots: "new" }).pipe(Effect.provide(snapEnv))
      )
      Assert.instanceOf(mismatchErr, TestCommand.TestsFailedError)

      yield* runCli(["--update-snapshots", "all"])
      Assert.includes(yield* fs.readFileString(snapPath), "v2")

      // Drop second snapshot -> plain output warns about it before the counts and still passes
      includeSecond = false
      const beforeCount = (yield* TestConsole.logLines).length
      const passed = yield* TestCommand.run(snapConfig, { root: dir }).pipe(Effect.provide(snapEnv))
      Assert.strictEquals(TestReport.summarize(passed).failed, 0)
      const newLines = (yield* TestConsole.logLines).slice(beforeCount).flatMap((line) => String(line).split("\n"))
      const warning = newLines.indexOf("! snap.test.ts: 1 obsolete snapshot: cmd-snaps › second")
      Assert.isTrue(warning >= 0 && warning < newLines.findIndex((line) => line.startsWith(" Test Files ")))

      // jsonl mode prints only JSON events and no obsolete warning
      const beforeJsonl = (yield* TestConsole.logLines).length
      yield* TestCommand.run(snapConfig, { root: dir, format: "jsonl" }).pipe(Effect.provide(snapEnv))
      const jsonlLines = (yield* TestConsole.logLines).slice(beforeJsonl).map(String)
      Assert.isFalse(jsonlLines.some((line) => line.includes("obsolete snapshot")))
    }))
  })
})
