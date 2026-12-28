// Real workers: `NodeTestWorker.layerThreads` and `layerProcesses` of
// `@effect/platform-node` (`TestRpc.layerWorkers` over `NodeWorker`), each
// running `fixtures/workers/entry.ts`.
import * as NodeTestWorker from "@effect/platform-node/NodeTestWorker"
import { Cause, Duration, Effect, Layer, Schema } from "effect"
import { Assert, Test, TestAnnotation, TestClock, TestServices, TestSnapshot } from "effect/testing"
import { TestReport, TestRpc, TestRunner } from "effect/testing/runner"
import { Worker } from "effect/workers"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const fixture = (name: string) => new URL(`./fixtures/workers/${name}.ts`, import.meta.url).href
// Select exactly one way to terminate a worker per job.
const termination = (name: "crash" | "rejection" | "exit" | "output-exit") => ({
  id: fixture("termination"),
  run: { select: { tags: [name] } }
})
const mathSpecs = new URL("./fixtures/math-specs.ts", import.meta.url).href
const fiberLeaks = new URL("./fixtures/protocol/fiber-leak-specs.ts", import.meta.url).href

const entry = new URL(fixture("entry"))
const silent = new URL(fixture("silent"))
const earlyMessage = new URL(fixture("early-message"))
const disconnect = new URL(fixture("disconnect"))
const delayedOutput = new URL(fixture("delayed-output"))

// what the fixtures' crashes print stays out of the run's output
const variants = [
  {
    name: "worker threads",
    workers: (capacity: number, worker: URL = entry, startTimeout?: Duration.Input) =>
      NodeTestWorker.layerThreads(worker, { capacity, startTimeout, stdout: true, stderr: true })
  },
  {
    name: "child processes",
    workers: (capacity: number, worker: URL = entry, startTimeout?: Duration.Input) =>
      NodeTestWorker.layerProcesses(worker, {
        capacity,
        startTimeout,
        stdio: ["ignore", "ignore", "ignore", "ipc"]
      })
  }
] as const

const isBun = "Bun" in globalThis
// Bun before 1.4 gives worker threads no `stdout` and `stderr` of their own
const isBunWithoutWorkerStdio = isBun && /^1\.[0-3]\./.test(process.versions.bun ?? "")

const failureText = (file: TestReport.File<TestAnnotation.Encoded>): string =>
  file.failure === undefined ? "" : Cause.pretty(file.failure)

export default Test.root({ label: "real workers", layer: TestServices.live })(function*() {
  for (const variant of variants) {
    const workers = variant.workers
    const mirrored = "Deno" in globalThis && variant.name === "worker threads"
    const inherited = isBunWithoutWorkerStdio && variant.name === "worker threads"

    // Inherit the project's concurrency. Each case can start several real
    // workers and a burst of cold starts competes with IPC and shutdown.
    yield* Test.suite(variant.name)(function*() {
      yield* Test.test("advertises output isolation only when neither stream reaches the host")(function*() {
        const service = yield* TestRunner.Workers.pipe(Effect.provide(workers(1)))
        Assert.strictEquals(service.isolatedOutput, !mirrored && !inherited)
      })

      for (const file of ["unsettled", "unsettled-cleanup", "unsettled-promise"]) {
        yield* Test.test(`a timed out attempt still running retires the worker (${file})`)(function*() {
          // The short deadline belongs to the attempt. Allow for cold worker
          // startup before testing whether the pool retires that worker.
          const run = yield* TestRunner.run([
            { id: fixture(file), isolate: false, timeout: "20 seconds" },
            { id: fixture("globals"), isolate: false }
          ]).pipe(Effect.provide(workers(1)))
          for (const result of run.files) {
            if (result.failure !== undefined) return Assert.fail(Cause.pretty(result.failure))
          }
          const stuck = Assert.present(TestReport.test(run.files[0], ["stuck"]))
          const fresh = Assert.present(TestReport.test(run.files[1], ["its globals are its own"]))
          Assert.strictEquals(stuck.status, "failed")
          Assert.strictEquals(stuck.attempts.length, 0)
          Assert.strictEquals(fresh.status, "passed")
        })
      }

      // Bun ignores module URL `?query` strings when caching imports, so
      // `?shared-1` and `?shared-2` reuse the same cached module evaluation.
      yield* Test.test({
        label: "an isolated file gets fresh modules and globals; files without isolate share them",
        ignore: isBun
      })(
        function*() {
          const run = yield* TestRunner.run([
            { id: `${fixture("globals")}?isolated-1` },
            { id: `${fixture("globals")}?isolated-2` }
          ]).pipe(Effect.provide(workers(1)))
          Assert.equals(TestReport.summarize(run).passed, 2)

          const shared = yield* TestRunner.run([
            { id: `${fixture("globals")}?shared-1`, isolate: false },
            { id: `${fixture("globals")}?shared-2`, isolate: false }
          ]).pipe(Effect.provide(workers(1)))
          const summary = TestReport.summarize(shared)
          Assert.equals([summary.passed, summary.failed], [1, 1])
        }
      )

      for (
        const [file, what] of [
          ["crash", "an uncaught error"],
          ["rejection", "an unhandled rejection"],
          ["exit", "process.exit(0)"]
        ] as const
      ) {
        yield* Test.test(`${what} fails its file, and the other files run`)(function*() {
          const run = yield* TestRunner.run([termination(file), { id: mathSpecs }]).pipe(
            Effect.provide(workers(2))
          )
          const [failed, other] = run.files
          Assert.strictEquals(failed.status, "failed")
          Assert.includes(failureText(failed), "WorkerReceiveError")
          Assert.strictEquals(TestReport.summarize(failed).passed, 0)
          Assert.equals([TestReport.summarize(other).passed, TestReport.summarize(other).failed], [1, 1])
        })
      }

      // Bun's `process.getActiveResourcesInfo()` always returns `[]`, so active
      // resource leak reports are empty on Bun.
      yield* Test.test({
        label: "a worker whose test left a timer exits when its file ends",
        ignore: isBun
      })(function*() {
        // were the worker waited for until it is terminated, the test would time out
        const run = yield* TestRunner.run([{ id: fixture("timer") }]).pipe(
          Effect.provide(workers(1)),
          Effect.provideService(Worker.CloseTimeout, Duration.minutes(5))
        )
        Assert.strictEquals(TestReport.summarize(run).passed, 1)
        // and the file is reported to have left it open
        const root = Assert.present(run.files[0].root)
        Assert.hasTag(root, "Suite")
        const leaks = yield* TestAnnotation.decode(root.annotations, TestAnnotation.leaks, Schema.toCodecJson)
        Assert.equals(leaks.resources, ["Timeout"])
      })

      yield* Test.test("a fiber a file left running is reported")(function*() {
        const run = yield* TestRunner.run([{ id: fiberLeaks }]).pipe(Effect.provide(workers(1)))
        const root = Assert.present(run.files[0].root)
        Assert.hasTag(root, "Suite")
        const leaks = yield* TestAnnotation.decode(root.annotations, TestAnnotation.leaks, Schema.toCodecJson)
        Assert.equals(leaks.fibers.map(({ name, state }) => ({ name, state })), [{ name: "poll", state: "Blocked" }])
      })

      // Bun's `process.getActiveResourcesInfo()` always returns `[]`.
      yield* Test.test({
        label: "a file that leaves a timer fails when the run asks, and a clean one does not",
        ignore: isBun
      })(function*() {
        const run = yield* TestRunner.run([
          { id: fixture("timer"), run: { failOnLeaks: true } },
          { id: mathSpecs, run: { failOnLeaks: true } }
        ]).pipe(Effect.provide(workers(2)))
        const [leaking, clean] = run.files
        const failure = leaking.root?._tag === "Suite" ? leaking.root.failure : undefined
        Assert.strictEquals(failure !== undefined && Cause.pretty(failure).includes("Timeout"), true)
        Assert.equals([TestReport.summarize(clean).passed, TestReport.summarize(clean).failed], [1, 1])
        Assert.strictEquals(clean.root?._tag === "Suite" ? clean.root.failure : "not a suite", undefined)
      })

      yield* Test.test({
        label: "what a worker writes goes to onOutput with its file, also just before it dies",
        ignore: inherited
      })(function*() {
        const outputs: Array<TestRunner.Output> = []
        const crashes = variant.name === "child processes" ? [{ ...termination("crash"), file: "crash.ts" }] : []
        yield* TestRunner.run(
          [
            { id: fixture("output"), file: "output.ts" },
            { ...termination("output-exit"), file: "exit.ts" },
            ...crashes
          ],
          { onOutput: (output) => Effect.sync(() => void outputs.push(output)) }
        ).pipe(Effect.provide(workers(3)))
        const written = (file: string, stream: "stdout" | "stderr") =>
          outputs.filter((output) => output.file === file && output.stream === stream).map(({ text }) => text).join("")
        Assert.strictEquals(written("output.ts", "stdout"), "out\né\n")
        // Bun 1.3 adds a line of its own to stderr
        Assert.match(written("output.ts", "stderr"), /^err\n/)
        Assert.match(written("exit.ts", "stderr"), /^last words\n/)
        // an uncaught error in a process: Node prints it before the process exits
        if (crashes.length > 0) Assert.includes(written("crash.ts", "stderr"), "thrown outside any test")
      })

      yield* Test.test({
        label: mirrored
          ? "mirrored output retires the worker without writing private markers"
          : "a delayed sink drains both pipes before the same worker runs the next file",
        ignore: inherited
      })(function*() {
        const outputs: Array<TestRunner.Output> = []
        const run = yield* TestRunner.run([
          { id: delayedOutput.href, file: "first.ts", isolate: false },
          { id: delayedOutput.href, file: "second.ts", isolate: false }
        ], {
          onOutput: Effect.fnUntraced(function*(output) {
            outputs.push(output)
            if (output.text.includes("first 1")) yield* Effect.sleep("200 millis")
          })
        }).pipe(Effect.provide(workers(1)))
        Assert.equals(run.files.map((file) => file.status), ["passed", "passed"])
        for (const [job, file] of ["first.ts", "second.ts"].entries()) {
          const written = (stream: string) =>
            outputs.filter((o) => o.file === file && o.job === job && o.stream === stream).map((o) => o.text).join("")
          const runNumber = mirrored ? 1 : job + 1
          Assert.strictEquals(written("stdout"), `first ${runNumber}\né ${runNumber}\n`)
          Assert.includes(written("stderr"), `error ${runNumber}\nlast ${runNumber}\n`)
        }
        Assert.strictEquals(outputs.some((o) => o.text.includes("\0")), false)
      })

      yield* Test.test("a worker that does not start within startTimeout fails its file, and the other files run")(
        function*() {
          const run = yield* TestRunner.run([
            { id: mathSpecs, workers: workers(1, silent, "200 millis") },
            { id: mathSpecs }
          ]).pipe(Effect.provide(workers(1)))
          const [failed, other] = run.files
          Assert.strictEquals(failed.status, "failed")
          Assert.includes(failureText(failed), `The test worker ${silent.href} did not start within 200ms`)
          Assert.equals([TestReport.summarize(other).passed, TestReport.summarize(other).failed], [1, 1])
        }
      )

      yield* Test.test("a data message does not satisfy the worker startup handshake")(function*() {
        const run = yield* TestRunner.run([
          // The outer deadline also covers process startup and shutdown
          // under load. Only the handshake uses the short limit.
          { id: mathSpecs, workers: workers(1, earlyMessage, "200 millis"), timeout: "10 seconds" },
          { id: mathSpecs }
        ]).pipe(Effect.provide(workers(1)))
        const [failed, other] = run.files
        Assert.strictEquals(failed.status, "failed")
        Assert.includes(failureText(failed), `The test worker ${earlyMessage.href} did not start within 200ms`)
        Assert.equals([TestReport.summarize(other).passed, TestReport.summarize(other).failed], [1, 1])
      })

      if (!isBun && !("Deno" in globalThis)) {
        yield* Test.test("replaces a captured worker that dies while idle before dispatching the next file")(
          function*() {
            const dir = yield* Effect.acquireRelease(
              Effect.sync(() => mkdtempSync(join(tmpdir(), "etest-idle-"))),
              (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true }))
            )
            const signal = join(dir, "exit")
            const first = new URL(fixture("idle-exit"))
            first.searchParams.set("signal", signal)
            const platform = yield* TestRunner.Workers.pipe(Effect.provide(workers(1)))
            let alive: (() => boolean) | undefined
            const observed = TestRunner.Workers.of({
              ...platform,
              spawn: (...args) =>
                Effect.tap(platform.spawn(...args), (client) =>
                  Effect.sync(() => {
                    alive = client.isAlive
                  }))
            })
            // Wait for the terminal receive notification before the pool is
            // asked for a client. The second job's deadline bounds this wait.
            const snapshots = Layer.effect(
              TestSnapshot.Store,
              Effect.gen(function*() {
                writeFileSync(signal, "")
                const check = Assert.present(alive)
                while (check()) yield* Effect.sleep(10)
                return TestSnapshot.makeMemory()
              })
            )
            const run = yield* TestRunner.run([
              { id: first.href, isolate: false },
              { id: fixture("globals"), snapshots, isolate: false, timeout: "10 seconds" }
            ], { onOutput: () => Effect.void }).pipe(Effect.provideService(TestRunner.Workers, observed))
            Assert.equals(run.files.map((file) => file.status), ["passed", "passed"])
            Assert.strictEquals(TestReport.summarize(run).passed, 2)
          }
        )
      }

      if (variant.name === "child processes" && !isBun && !("Deno" in globalThis)) {
        for (const frozen of [false, true]) {
          yield* Test.test(`a disconnect fails only the active request under a ${frozen ? "frozen" : "live"} clock`)(
            function*() {
              const program = TestRunner.run([
                {
                  id: mathSpecs,
                  workers: NodeTestWorker.layerProcesses(disconnect, { capacity: 1 }),
                  timeout: "5 seconds"
                },
                { id: mathSpecs }
              ]).pipe(Effect.provide(workers(1)))
              const run = yield* frozen ? Effect.provide(program, TestClock.layer()) : program
              const [failed, other] = run.files
              Assert.strictEquals(failed.status, "failed")
              Assert.includes(failureText(failed), "worker IPC channel disconnected")
              Assert.equals([TestReport.summarize(other).passed, TestReport.summarize(other).failed], [1, 1])
            }
          )
        }
      }

      yield* Test.test("a file timeout stops a synchronous loop by terminating the worker")(function*() {
        const run = yield* TestRunner.run([{ id: fixture("loop"), timeout: "1 second" }]).pipe(
          Effect.provide(workers(1)),
          Effect.provideService(Worker.CloseTimeout, Duration.millis(100))
        )
        const [file] = run.files
        Assert.strictEquals(file.status, "failed")
        Assert.includes(failureText(file), "Timeout of 1s exceeded by the file")
      })
    })
  }

  // A worker thread passes the error of its entry on; a child process writes
  // it to its own stderr and only exits
  yield* Test.test("a worker thread whose entry throws fails its file with that error")(function*() {
    const run = yield* TestRunner.run([{ id: mathSpecs }]).pipe(
      Effect.provide(variants[0].workers(1, new URL(fixture("broken-entry"))))
    )
    Assert.includes(failureText(run.files[0]), "the entry is broken")
  })

  yield* Test.fn("NodeTestWorker.layerResourceUsage leaves out maxRss where the runtime has no process.resourceUsage")(
    () => {
      // as on Deno; replaced and restored within one synchronous run
      const resourceUsage = process.resourceUsage
      Object.assign(process, { resourceUsage: undefined })
      try {
        const sample = Effect.runSync(
          Effect.flatMap(TestRpc.ResourceUsage, (usage) => usage.current).pipe(
            Effect.provide(NodeTestWorker.layerResourceUsage)
          )
        )
        Assert.notContains(Object.keys(sample ?? {}), "maxRss")
      } finally {
        Object.assign(process, { resourceUsage })
      }
    }
  )

  // JSON by default; legacy advanced serialization when requested
  yield* Test.suite("child processes by serialization")(function*() {
    for (const serialization of [undefined, "advanced"] as const) {
      yield* Test.test(`files run with serialization ${serialization ?? "by default"}`)(function*() {
        const run = yield* TestRunner.run([{ id: mathSpecs }]).pipe(
          Effect.provide(NodeTestWorker.layerProcesses(entry, { capacity: 1, serialization }))
        )
        const summary = TestReport.summarize(run)
        Assert.equals([summary.passed, summary.failed], [1, 1])
      })
    }
  })
})
