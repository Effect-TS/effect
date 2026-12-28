import { Cause, Clock, Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect"
import { RpcClientError } from "effect/rpc/RpcClientError"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import { Assert, Test, TestFailure, TestSnapshot } from "effect/testing"
import {
  type TestEvent,
  TestEvent as TestEventModule,
  TestExecutor,
  TestLoader,
  TestReport,
  TestRpc,
  TestRunner
} from "effect/testing/runner"
import { WorkerReceiveError } from "effect/workers/WorkerError"
import { failureOf, withMicrotaskScheduler } from "./support.ts"

interface RecordedRun {
  readonly workerId: number
  readonly module: TestLoader.Answer
  readonly loader: TestLoader.Loader["Service"]
  readonly options: TestExecutor.RunOptions | undefined
}

// In-memory `TestRunner.Workers` helper: runs `TestExecutor.stream` in process
// so the runner's scheduling, pooling, timeouts, loaders and bail logic can be
// tested deterministically without spawning OS threads or processes.
const makeMemoryWorkers = (options: {
  readonly loadDuringSpawn?: boolean | undefined
  readonly loadDuringSpawnKey?: object | undefined
  readonly capacity?: number | "unbounded" | undefined
  readonly codecFor?: RpcSerialization.CodecFor | undefined
  readonly specs?: Record<string, Test.Root> | undefined
  readonly onSpawn?: ((workerId: number) => void) | undefined
  readonly onClose?: ((workerId: number) => void) | undefined
  readonly onRun?:
    | ((
      context: RecordedRun
    ) => Stream.Stream<TestEvent.PartialEvent, TestLoader.LoadError | RpcClientError> | undefined)
    | undefined
} = {}) => {
  const codecFor = options.codecFor ?? Schema.toCodecJson as RpcSerialization.CodecFor
  let nextId = 0
  let spawned = 0
  let closed = 0
  let live = 0
  let maxLive = 0
  let active = 0
  let maxActive = 0
  const runs: Array<RecordedRun> = []

  const layer: Layer.Layer<TestRunner.Workers> = Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity: options.capacity ?? 4,
      loadDuringSpawn: options.loadDuringSpawn,
      loadDuringSpawnKey: options.loadDuringSpawnKey,
      spawn: Effect.fnUntraced(function*(loader: TestLoader.Loader["Service"]) {
        const workerId = nextId++
        spawned++
        live++
        if (live > maxLive) maxLive = live
        options.onSpawn?.(workerId)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            closed++
            live--
            options.onClose?.(workerId)
          })
        )
        return TestRpc.Client.of({
          codecFor,
          Run: ({ module, options: runOptions }) => {
            const record: RecordedRun = { workerId, module, loader, options: runOptions }
            runs.push(record)
            const custom = options.onRun?.(record)
            const inner: Stream.Stream<TestEvent.PartialEvent, TestLoader.LoadError | RpcClientError> =
              custom !== undefined
                ? custom
                : Stream.unwrap(Effect.suspend(() => {
                  const spec = options.specs?.[module.url]
                  if (spec === undefined) {
                    return Effect.fail(
                      new TestLoader.LoadError({
                        specifier: module.url,
                        cause: new Error(`module not found: ${module.url}`)
                      })
                    )
                  }
                  return Effect.succeed(
                    Stream.mapEffect(
                      TestExecutor.stream(spec, runOptions),
                      (event) => Effect.orDie(TestEventModule.serializeEvent(event, codecFor))
                    )
                  )
                }))
            return Stream.unwrap(Effect.gen(function*() {
              yield* Effect.acquireRelease(
                Effect.sync(() => {
                  active++
                  if (active > maxActive) maxActive = active
                }),
                () =>
                  Effect.sync(() => {
                    active--
                  })
              )
              return inner
            }))
          }
        })
      })
    })
  )

  return {
    layer,
    runs,
    stats: () => ({ spawned, closed, live, maxLive, active, maxActive })
  } as const
}

const passingSpec = (label: string): Test.Root => Test.root(label)([Test.test("passes")(Effect.void)])

const failingSpec = (label: string): Test.Root => Test.root(label)([Test.test("fails")(Effect.fail("boom"))])

// Workers whose worker writes, through the sink it is spawned with, a line
// when it runs a file and one when it closes
const makeOutputWorkers = () => {
  const codecFor = Schema.toCodecJson as RpcSerialization.CodecFor
  const sinks: Array<boolean> = []
  const layer = Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity: 1,
      spawn: Effect.fnUntraced(function*(_loader, _snapshots, options) {
        const onOutput = options?.onOutput
        sinks.push(onOutput !== undefined)
        const write = (text: string) => onOutput === undefined ? Effect.void : onOutput({ stream: "stdout", text })
        yield* Effect.addFinalizer(() => write("closes\n"))
        return TestRpc.Client.of({
          codecFor,
          Run: ({ module, options }) =>
            Stream.unwrap(Effect.as(
              write(`runs ${module.url}\n`),
              Stream.mapEffect(
                TestExecutor.stream(passingSpec(module.url), options),
                (event) => Effect.orDie(TestEventModule.serializeEvent(event, codecFor))
              )
            ))
        })
      })
    })
  )
  return { layer, sinks } as const
}

export default Test.root("TestRunner")(function*() {
  yield* Test.suite("events and summaries")(function*() {
    const orderWorkers = makeMemoryWorkers({
      specs: { "a.ts": passingSpec("a"), "b.ts": passingSpec("b") }
    })

    yield* Test.test({
      label:
        "lists files in RunStarted, brackets each file's events with FileStarted and FileEnded, and ends with RunEnded",
      layer: orderWorkers.layer
    })(function*() {
      const events: Array<TestEvent.RunEvent> = []
      yield* TestRunner.run(
        [
          { id: "a.ts", file: "/repo/a.ts", project: "unit" },
          { id: "b.ts", file: "/repo/b.ts", project: "unit" }
        ],
        {
          maxWorkers: 1,
          onEvent: (event) => Effect.sync(() => void events.push(event))
        }
      )

      Assert.hasTag(events[0], "RunStarted")
      Assert.equals(events[0].jobs, [
        { id: "a.ts", file: "/repo/a.ts", project: "unit" },
        { id: "b.ts", file: "/repo/b.ts", project: "unit" }
      ])
      Assert.strictEquals(events[events.length - 1]._tag, "RunEnded")

      for (const job of [0, 1]) {
        const jobEvents = events.filter((event) => "job" in event && event.job === job)
        Assert.hasTag(jobEvents[0], "FileStarted")
        Assert.strictEquals(jobEvents[jobEvents.length - 1]._tag, "FileEnded")
        const innerTags = jobEvents.slice(1, -1).map((event) =>
          event._tag === "FileEvent" ? event.event._tag : event._tag
        )
        Assert.equals(innerTags, [
          "Discovered",
          "SuiteStarted",
          "TestStarted",
          "TestEnded",
          "SuiteEnded"
        ])
      }
    })

    const batch: Array<TestEvent.PartialEvent> = [
      {
        _tag: "Discovered",
        root: { _tag: "Suite", id: "", labels: ["root"], selected: true, children: [] },
        timestamp: 1
      },
      { _tag: "SuiteStarted", id: "", labels: ["root"], timestamp: 2 },
      { _tag: "SuiteEnded", id: "", labels: ["root"], annotations: {}, timestamp: 3 }
    ]
    yield* Test.test({
      label: "the host keeps a worker batch together and awaits each callback in order",
      layer: makeMemoryWorkers({ onRun: () => Stream.fromIterable(batch) }).layer
    })(function*() {
      const jobs = [{ id: "batched.ts" }]
      const batches: Array<Array<number>> = []
      yield* Stream.runForEachArray(TestRunner.stream(jobs), (events) =>
        Effect.sync(() => {
          const times = events.flatMap((event) => event._tag === "FileEvent" ? [event.event.timestamp] : [])
          if (times.length > 0) batches.push(times)
        }))
      Assert.equals(batches, [[1, 2, 3]])

      const seen: Array<number> = []
      const report = yield* TestRunner.run(jobs, {
        onEvent: Effect.fnUntraced(function*(event: TestEvent.RunEvent) {
          if (event._tag !== "FileEvent") return
          const previous = seen.length
          yield* Effect.yieldNow
          Assert.strictEquals(seen.length, previous)
          seen.push(event.event.timestamp)
        })
      })
      Assert.equals(seen, [1, 2, 3])
      Assert.strictEquals(TestReport.suite(report.files[0], ["root"])?.status, "ended")
    })

    const summaryWorkers = makeMemoryWorkers({
      specs: {
        "unit.ts": passingSpec("unit"),
        "int.ts": Test.root("int")([
          Test.test("ok")(Effect.void),
          Test.test("bad")(Effect.fail("nope"))
        ])
      }
    })

    yield* Test.test({
      label: "run returns the run, passes every event to onEvent, and reports each file's project",
      layer: summaryWorkers.layer
    })(function*() {
      const started: Array<{ readonly id: string; readonly project: string | undefined }> = []
      const summary = TestReport.summarize(
        yield* TestRunner.run(
          [
            { id: "unit.ts", project: "unit" },
            { id: "int.ts", project: "integration" }
          ],
          {
            onEvent: (event) =>
              Effect.sync(() => {
                if (event._tag === "FileStarted") started.push({ id: event.id, project: event.project })
              })
          }
        )
      )

      Assert.equals(started, [
        { id: "unit.ts", project: "unit" },
        { id: "int.ts", project: "integration" }
      ])
      Assert.strictEquals(summary.passed, 2)
      Assert.strictEquals(summary.failed, 1)
      Assert.strictEquals(summary.failures.length, 1)
      Assert.hasTag(summary.failures[0], "Test")
      Assert.strictEquals(summary.failures[0].file?.project, "integration")
    })

    const duplicateWorkers = makeMemoryWorkers({ specs: { "shared.ts": passingSpec("shared") } })

    yield* Test.test({
      label: "a file run by two jobs is reported as two files told apart by job index",
      layer: duplicateWorkers.layer
    })(function*() {
      const run = yield* TestRunner.run([
        { id: "shared.ts", project: "threads" },
        { id: "shared.ts", project: "processes" }
      ])

      const summary = TestReport.summarize(run)
      Assert.strictEquals(summary.passed, 2)
      Assert.strictEquals(summary.failed, 0)
      Assert.equals(run.files.map((file) => [file.job, file.id, file.project]), [
        [0, "shared.ts", "threads"],
        [1, "shared.ts", "processes"]
      ])
    })

    const clockWorkers = makeMemoryWorkers({ specs: { "a.ts": passingSpec("a") } })

    yield* Test.test({
      label: "stamps run and file events with the live clock even under TestClock",
      layer: clockWorkers.layer
    })(function*() {
      Assert.strictEquals(yield* Clock.currentTimeMillis, 0)

      const events: Array<TestEvent.RunEvent> = []
      yield* TestRunner.run([{ id: "a.ts" }], {
        onEvent: (event) => Effect.sync(() => void events.push(event))
      })

      const runnerEvents = events.filter((event) => event._tag !== "FileEvent")
      Assert.greaterThan(runnerEvents.length, 0)
      for (const event of runnerEvents) {
        Assert.greaterThan(event.timestamp, 1_000_000_000_000)
      }
    })
  })

  yield* Test.suite({ label: "failures and timeouts", sequential: true })(function*() {
    const loadWorkers = makeMemoryWorkers({ specs: { "good.ts": passingSpec("good") } })

    yield* Test.test({
      label: "a file that cannot be loaded fails and the other files still run",
      layer: loadWorkers.layer
    })(function*() {
      const summary = TestReport.summarize(
        yield* TestRunner.run([
          { id: "missing.ts" },
          { id: "good.ts" }
        ])
      )

      Assert.strictEquals(summary.passed, 1)
      Assert.strictEquals(summary.failed, 1)
      Assert.hasTag(summary.failures[0], "File")
      Assert.strictEquals(summary.failures[0].file?.id, "missing.ts")
      Assert.includes(Cause.pretty(Assert.present(summary.failures[0].file?.failure)), "missing.ts")
    })

    const emptyWorkers = makeMemoryWorkers({
      specs: { "empty.ts": Test.root("empty")([]) }
    })

    yield* Test.test({
      label: "a file that exports no tests fails unless failOnNoTests is false",
      layer: emptyWorkers.layer
    })(function*() {
      const failed = TestReport.summarize(yield* TestRunner.run([{ id: "empty.ts" }]))
      Assert.strictEquals(failed.passed, 0)
      Assert.strictEquals(failed.failed, 1)
      Assert.hasTag(failed.failures[0], "Suite")

      const allowed = TestReport.summarize(
        yield* TestRunner.run([
          { id: "empty.ts", run: { failOnNoTests: false } }
        ])
      )
      Assert.strictEquals(allowed.passed, 0)
      Assert.strictEquals(allowed.failed, 0)
    })

    const crashWorkers = makeMemoryWorkers({
      onRun: () =>
        Stream.fromIterable<TestEvent.PartialEvent>([
          {
            _tag: "Discovered",
            root: {
              _tag: "Suite",
              id: "",
              labels: ["root"],
              selected: true,
              children: [
                {
                  _tag: "Suite",
                  id: "0",
                  labels: ["root", "inner"],
                  selected: true,
                  children: [
                    {
                      _tag: "Test",
                      id: "0/0",
                      labels: ["root", "inner", "hangs"],
                      selected: true,
                      annotations: {},
                      settings: {}
                    }
                  ]
                }
              ]
            },
            timestamp: 1
          },
          { _tag: "SuiteStarted", id: "", labels: ["root"], timestamp: 2 },
          { _tag: "SuiteStarted", id: "0", labels: ["root", "inner"], timestamp: 3 },
          { _tag: "TestStarted", id: "0/0", labels: ["root", "inner", "hangs"], annotations: {}, timestamp: 4 }
        ]).pipe(
          Stream.concat(
            Stream.fail(
              new RpcClientError({ reason: new WorkerReceiveError({ message: "worker crashed" }) })
            )
          )
        )
    })

    yield* Test.test({
      label: "when a worker fails mid-file, open tests and suites end before FileFailed",
      layer: crashWorkers.layer
    })(function*() {
      const events: Array<TestEvent.RunEvent> = []
      const summary = TestReport.summarize(
        yield* TestRunner.run([{ id: "crash.ts" }], {
          onEvent: (event) => Effect.sync(() => void events.push(event))
        })
      )

      const trace = events
        .filter((event) => "job" in event)
        .map((event) =>
          event._tag === "FileEvent"
            ? `${event.event._tag} ${"id" in event.event ? event.event.id : ""}`.trim()
            : event._tag
        )

      Assert.equals(trace, [
        "FileStarted",
        "Discovered",
        "SuiteStarted",
        "SuiteStarted 0",
        "TestStarted 0/0",
        "TestEnded 0/0",
        "SuiteEnded 0",
        "SuiteEnded",
        "FileFailed",
        "FileEnded"
      ])
      for (const event of events) {
        if (event._tag === "FileEvent") {
          Assert.strictEquals(event.id, "crash.ts")
          Assert.strictEquals(event.job, 0)
        }
      }
      Assert.strictEquals(summary.failed, 2)
      Assert.equals(summary.failures.map((failure) => failure._tag), ["Test", "File"])
    })

    yield* Test.test("a successful stream end with an open test fails the file, retires and counts for bail")(
      function*() {
        const workers = makeMemoryWorkers({
          specs: { next: passingSpec("next") },
          onRun: ({ module }) =>
            module.url !== "bad" ?
              undefined :
              TestExecutor.stream(passingSpec("cut short")).pipe(
                Stream.mapEffect((event) => Effect.orDie(TestEventModule.serializeEvent(event, Schema.toCodecJson))),
                Stream.takeUntil((event) => event._tag === "TestStarted")
              )
        })
        const jobs = ["bad", "next"].map((id) => ({ id, isolate: false }))
        const run = yield* TestRunner.run(jobs, { maxWorkers: 1 }).pipe(Effect.provide(workers.layer))
        Assert.equals(run.files.map((file) => file.status), ["failed", "passed"])
        Assert.equals(workers.runs.map((record) => record.workerId), [0, 1])
        const summary = TestReport.summarize(run)
        Assert.equals(summary.failures.map((failure) => failure._tag), ["Test", "File"])
        const test = Assert.present(TestReport.test(run.files[0], ["cut short", "passes"]))
        Assert.instanceOf(Cause.squash(failureOf(test.result).cause), TestFailure.IncompleteError)
        const bailed = yield* TestRunner.run(jobs, { maxWorkers: 1, bail: 1 }).pipe(Effect.provide(workers.layer))
        Assert.equals(bailed.files.map((file) => file.status), ["failed", "skipped"])
      }
    )

    yield* Test.test("a prepared load is cancelled before the job after its deadline")(function*() {
      const timeline: Array<string> = []
      const workers = makeMemoryWorkers({
        specs: { a: passingSpec("a"), c: passingSpec("c") },
        onRun: ({ module }) => {
          timeline.push(module.url)
          return undefined
        }
      })
      const loader = Layer.succeed(TestLoader.Loader, {
        load: () => Effect.onInterrupt(Effect.never, () => Effect.sync(() => void timeline.push("cancelled")))
      })
      const run = yield* TestRunner.run([{ id: "a" }, { id: "b", loader, timeout: 100 }, { id: "c" }], {
        maxWorkers: 1
      }).pipe(Effect.provide(workers.layer))
      Assert.equals(run.files.map((file) => file.status), ["passed", "failed", "passed"])
      Assert.equals(timeline, ["a", "cancelled", "c"])
    })

    yield* Test.test({
      label: "file deadlines interrupt host loading and worker acquisition before the next file runs",
      // Let the real deadline measure these phases without competing imports in this worker.
      sequential: true,
      timeout: "3 seconds",
      layer: makeMemoryWorkers({ specs: { "good.ts": passingSpec("good") } }).layer
    })(function*() {
      const interrupted: Array<string> = []
      const stall = (phase: string) =>
        Effect.onInterrupt(Effect.never, () => Effect.sync(() => void interrupted.push(phase)))
      const loader = Layer.succeed(TestLoader.Loader, { load: () => stall("loader") })
      const snapshots = Layer.effect(
        TestSnapshot.Store,
        Effect.gen(function*() {
          yield* Effect.addFinalizer(() => Effect.sync(() => void interrupted.push("snapshot cleanup")))
          return yield* stall("snapshots")
        })
      )
      const workers = Layer.succeed(TestRunner.Workers, { capacity: 1, spawn: () => stall("spawn") })
      const run = yield* TestRunner.run([
        { id: "loading.ts", loader, timeout: "100 millis" },
        { id: "snapshots.ts", snapshots, timeout: "100 millis" },
        { id: "starting.ts", workers, timeout: "100 millis" },
        { id: "good.ts" }
      ], { maxWorkers: 1 })
      Assert.equals(interrupted, ["loader", "snapshots", "snapshot cleanup", "spawn"])
      Assert.equals(run.files.map((file) => file.status), ["failed", "failed", "failed", "passed"])
      for (const file of run.files.slice(0, 3)) {
        Assert.includes(Cause.pretty(Assert.present(file.failure)), "Timeout of 100ms exceeded by the file")
      }
    })

    const slowStoreWorkers = makeMemoryWorkers({
      specs: { "slow.ts": passingSpec("slow"), "next.ts": passingSpec("next") }
    })
    yield* Test.test({
      label: "a stalled snapshot release does not occupy the only worker after the file deadline",
      timeout: "3 seconds",
      layer: slowStoreWorkers.layer
    })(function*() {
      const gate = yield* Deferred.make<void>()
      const finished = yield* Deferred.make<void>()
      let closes = 0
      const snapshots = Layer.effect(
        TestSnapshot.Store,
        Effect.gen(function*() {
          yield* Effect.addFinalizer(() =>
            Effect.gen(function*() {
              closes++
              yield* Deferred.await(gate)
              yield* Deferred.succeed(finished, undefined)
            })
          )
          return TestSnapshot.Store.defaultValue()
        })
      )
      const run = yield* TestRunner.run([
        { id: "slow.ts", snapshots, timeout: 100, isolate: false },
        { id: "next.ts", isolate: false }
      ], { maxWorkers: 1 }).pipe(Effect.ensuring(Deferred.succeed(gate, undefined)))
      yield* Deferred.await(finished)
      Assert.strictEquals(closes, 1)
      Assert.equals(slowStoreWorkers.runs.map((record) => record.workerId), [0, 1])
      Assert.equals(run.files.map((file) => file.status), ["failed", "passed"])
      Assert.includes(Cause.pretty(Assert.present(run.files[0].failure)), "Timeout of 100ms exceeded by the file")
    })

    const chatty = makeMemoryWorkers({
      specs: {
        "chatty.ts": Test.root("chatty")(
          Array.from({ length: 12 }, (_, i) =>
            Test.test(String(i))(
              Effect.sleep("15 millis").pipe(
                Effect.provideService(Clock.Clock, Clock.Clock.defaultValue())
              )
            ))
        )
      }
    })
    yield* Test.test({
      label: "events do not reset the file deadline",
      layer: chatty.layer
    })(function*() {
      const run = yield* TestRunner.run([{ id: "chatty.ts", timeout: "100 millis" }])
      const failure = TestReport.summarize(run).failures.find((failure) => failure._tag === "File")
      Assert.hasTag(failure, "File")
      Assert.includes(Cause.pretty(Assert.present(failure.file.failure)), "Timeout of 100ms exceeded by the file")
    })

    const timeoutWorkers = makeMemoryWorkers({
      specs: {
        "slow.ts": Test.root("slow")([
          Test.test("never finishes")(Effect.never)
        ])
      }
    })

    // a job's timeout runs on the live clock: this test keeps its TestClock, which never moves
    yield* Test.test({
      label: "a file that exceeds its job timeout fails and ends its started tests",
      layer: timeoutWorkers.layer
    })(function*() {
      const events: Array<TestEvent.RunEvent> = []
      const summary = TestReport.summarize(
        yield* TestRunner.run([{ id: "slow.ts", timeout: "500 millis" }], {
          onEvent: (event) => Effect.sync(() => void events.push(event))
        })
      )

      const fileFailed = events.find((event) => event._tag === "FileFailed")
      Assert.hasTag(fileFailed, "FileFailed")
      const found = Cause.findError(fileFailed.cause)
      Assert.isSuccess(found)
      const error = found.success
      Assert.instanceOf(error, TestFailure.TimeoutError)
      Assert.strictEquals(error.phase, "file")
      Assert.includes(Cause.pretty(fileFailed.cause), "Timeout of 500ms exceeded by the file")
      const testEnded = events.find(
        (event) => event._tag === "FileEvent" && event.event._tag === "TestEnded"
      )
      Assert.hasTag(testEnded, "FileEvent")
      Assert.hasTag(testEnded.event, "TestEnded")
      const result = failureOf(testEnded.event.result)
      const incomplete = Cause.findError(result.cause)
      Assert.isSuccess(incomplete)
      Assert.instanceOf(incomplete.success, TestFailure.IncompleteError)
      Assert.someSatisfy(summary.failures, (failure) => failure._tag === "Test")
      Assert.someSatisfy(summary.failures, (failure) => failure._tag === "File")
    })
  })

  yield* Test.suite("the codec of a run")(function*() {
    // a codec of its own, which a worker over another transport would have
    const otherCodecFor: RpcSerialization.CodecFor = (schema) => Schema.toCodecJson(schema)
    const otherWorkers = makeMemoryWorkers({ specs: { "a.ts": passingSpec("a") }, codecFor: otherCodecFor })

    yield* Test.test({
      label: "a file whose worker serializes with another codec than the run's fails, and its worker is kept",
      layer: otherWorkers.layer
    })(function*() {
      const run = yield* TestRunner.run([{ id: "a.ts", isolate: false }, { id: "a.ts", isolate: false }], {
        maxWorkers: 1
      })
      const summary = TestReport.summarize(run)
      Assert.equals([summary.passed, summary.failed], [0, 2])
      Assert.includes(
        Cause.pretty(Assert.present(run.files[0].failure)),
        "the worker of a.ts serializes annotations with another codec than the codec of the run"
      )
      Assert.strictEquals(otherWorkers.runs.length, 0)
      Assert.strictEquals(otherWorkers.stats().spawned, 1)
    })

    yield* Test.test({
      label: "a run that names the codec of its workers runs their files",
      layer: otherWorkers.layer
    })(function*() {
      const summary = TestReport.summarize(yield* TestRunner.run([{ id: "a.ts" }], { codecFor: otherCodecFor }))
      Assert.equals([summary.passed, summary.failed], [1, 0])
    })

    yield* Test.test(
      "a run names the codec of a serialization its workers build themselves, whatever build it takes it from"
    )(function*() {
      const codecOf = (layer: Layer.Layer<RpcSerialization.RpcSerialization>) =>
        Effect.service(RpcSerialization.RpcSerialization).pipe(
          Effect.map((serialization) => serialization.codecFor),
          Effect.provide(layer)
        )
      for (const options of [{}, { fingerprintPayloads: true }]) {
        // two builds, as when each job's workers build their serialization in the run
        const workerCodecFor = yield* codecOf(RpcSerialization.layerSchemaBinary(options))
        const runCodecFor = yield* codecOf(RpcSerialization.layerSchemaBinary(options))
        const workers = makeMemoryWorkers({ specs: { "a.ts": passingSpec("a") }, codecFor: workerCodecFor })
        const summary = TestReport.summarize(
          yield* TestRunner.run([{ id: "a.ts" }], { codecFor: runCodecFor }).pipe(Effect.provide(workers.layer))
        )
        Assert.equals([summary.passed, summary.failed], [1, 0])
      }
    })
  })

  yield* Test.suite("concurrency and worker pooling")(function*() {
    yield* Test.test("invalid limits fail before the run starts or workers spawn")(function*() {
      for (const n of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        for (const options of [{ bail: n }, { maxWorkers: n }, { capacity: n }]) {
          const workers = makeMemoryWorkers(options.capacity === undefined ? {} : { capacity: options.capacity })
          const events: Array<string> = []
          const exit = yield* TestRunner.run([{ id: "a.ts" }], {
            bail: options.bail,
            maxWorkers: options.maxWorkers,
            onEvent: (event) =>
              Effect.sync(() => {
                events.push(event._tag)
              })
          }).pipe(Effect.provide(workers.layer), Effect.exit)
          Assert.isExitFailure(exit)
          Assert.instanceOf(Cause.squash(exit.cause), RangeError)
          Assert.equals(events, [])
          Assert.strictEquals(workers.stats().spawned, 0)
        }
      }
    })

    const capGate = Deferred.makeUnsafe<void>()
    const capTwoRunning = Deferred.makeUnsafe<void>()
    let capArrived = 0
    const capWorkers = makeMemoryWorkers({
      capacity: 2,
      specs: Object.fromEntries(
        ["a.ts", "b.ts", "c.ts", "d.ts"].map((name) => [
          name,
          Test.root(name)([
            Test.test("waits")(function*() {
              capArrived++
              if (capArrived === 2) yield* Deferred.succeed(capTwoRunning, undefined)
              yield* Deferred.await(capGate)
            })
          ])
        ])
      )
    })

    yield* Test.test({
      label: "runs files concurrently up to the workers' capacity by default",
      layer: capWorkers.layer
    })(function*() {
      const fiber = yield* TestRunner.run([
        { id: "a.ts" },
        { id: "b.ts" },
        { id: "c.ts" },
        { id: "d.ts" }
      ]).pipe(Effect.forkChild)

      yield* Deferred.await(capTwoRunning)
      Assert.strictEquals(capWorkers.stats().active, 2)
      yield* Deferred.succeed(capGate, undefined)
      const summary = TestReport.summarize(yield* Fiber.join(fiber))

      Assert.strictEquals(summary.passed, 4)
      Assert.strictEquals(capWorkers.stats().maxActive, 2)
    })

    const maxGate = Deferred.makeUnsafe<void>()
    const maxTwoRunning = Deferred.makeUnsafe<void>()
    let maxArrived = 0
    const maxOverrideWorkers = makeMemoryWorkers({
      capacity: 8,
      specs: Object.fromEntries(
        ["a.ts", "b.ts", "c.ts"].map((name) => [
          name,
          Test.root(name)([
            Test.test("waits")(function*() {
              maxArrived++
              if (maxArrived === 2) yield* Deferred.succeed(maxTwoRunning, undefined)
              yield* Deferred.await(maxGate)
            })
          ])
        ])
      )
    })

    yield* Test.test({
      label: "maxWorkers overrides the workers' capacity",
      layer: maxOverrideWorkers.layer
    })(function*() {
      const fiber = yield* TestRunner.run(
        [{ id: "a.ts" }, { id: "b.ts" }, { id: "c.ts" }],
        { maxWorkers: 2 }
      ).pipe(Effect.forkChild)

      yield* Deferred.await(maxTwoRunning)
      Assert.strictEquals(maxOverrideWorkers.stats().active, 2)
      yield* Deferred.succeed(maxGate, undefined)
      const summary = TestReport.summarize(yield* Fiber.join(fiber))

      Assert.strictEquals(summary.passed, 3)
      Assert.strictEquals(maxOverrideWorkers.stats().maxActive, 2)
    })

    const isolatedWorkers = makeMemoryWorkers({
      specs: { "a.ts": passingSpec("a"), "b.ts": passingSpec("b"), "c.ts": passingSpec("c") }
    })

    yield* Test.test({
      label: "a job is isolated by default: each gets a fresh worker closed after it",
      layer: isolatedWorkers.layer
    })(function*() {
      const summary = TestReport.summarize(
        yield* TestRunner.run(
          [{ id: "a.ts" }, { id: "b.ts" }, { id: "c.ts" }],
          { maxWorkers: 1 }
        )
      )

      Assert.strictEquals(summary.passed, 3)
      Assert.equals(isolatedWorkers.runs.map((run) => run.workerId), [0, 1, 2])
      Assert.strictEquals(isolatedWorkers.stats().spawned, 3)
      Assert.strictEquals(isolatedWorkers.stats().closed, 3)
      Assert.strictEquals(isolatedWorkers.stats().maxLive, 1)
    })

    const sharedWorkers = makeMemoryWorkers({
      specs: { "a.ts": passingSpec("a"), "b.ts": passingSpec("b"), "c.ts": passingSpec("c") }
    })

    yield* Test.test({
      label: "jobs with isolate: false share workers",
      layer: sharedWorkers.layer
    })(function*() {
      const summary = TestReport.summarize(
        yield* TestRunner.run(
          [
            { id: "a.ts", isolate: false },
            { id: "b.ts", isolate: false },
            { id: "c.ts", isolate: false }
          ],
          { maxWorkers: 1 }
        )
      )

      Assert.strictEquals(summary.passed, 3)
      Assert.equals(sharedWorkers.runs.map((run) => run.workerId), [0, 0, 0])
      Assert.strictEquals(sharedWorkers.stats().spawned, 1)
      Assert.strictEquals(sharedWorkers.stats().closed, 1)
    })

    const defaultWorkers = makeMemoryWorkers({ specs: { "default.ts": passingSpec("default") } })
    const customWorkers = makeMemoryWorkers({ specs: { "custom.ts": passingSpec("custom") } })

    yield* Test.test({
      label: "a job runs on the workers of its own layer, others on the run's",
      layer: defaultWorkers.layer
    })(function*() {
      const summary = TestReport.summarize(
        yield* TestRunner.run([
          { id: "default.ts" },
          { id: "custom.ts", workers: customWorkers.layer }
        ])
      )

      Assert.strictEquals(summary.passed, 2)
      Assert.equals(defaultWorkers.runs.map((run) => run.module.url), ["default.ts"])
      Assert.equals(customWorkers.runs.map((run) => run.module.url), ["custom.ts"])
    })

    let totalLive = 0
    let maxTotalLive = 0
    const track = {
      onSpawn: () => {
        totalLive++
        if (totalLive > maxTotalLive) maxTotalLive = totalLive
      },
      onClose: () => {
        totalLive--
      }
    }
    const evictWorkersA = makeMemoryWorkers({ specs: { "a.ts": passingSpec("a") }, ...track })
    const evictWorkersB = makeMemoryWorkers({ specs: { "b.ts": passingSpec("b") }, ...track })

    yield* Test.test({
      label: "at most maxWorkers live: an idle worker of other workers closes to make room",
      layer: evictWorkersA.layer
    })(function*() {
      const summary = TestReport.summarize(
        yield* TestRunner.run(
          [
            { id: "a.ts", isolate: false },
            { id: "b.ts", isolate: false, workers: evictWorkersB.layer }
          ],
          { maxWorkers: 1 }
        )
      )

      Assert.strictEquals(summary.passed, 2)
      Assert.strictEquals(maxTotalLive, 1)
      Assert.strictEquals(evictWorkersA.stats().closed, 1)
      Assert.strictEquals(evictWorkersB.stats().closed, 1)
    })

    for (const failure of ["client", "flush", "shutdown"]) {
      yield* Test.test(`a ${failure} defect releases both the worker and snapshot store`)(function*() {
        let closed = 0
        const snapshots = Layer.effect(
          TestSnapshot.Store,
          Effect.acquireRelease(
            Effect.sync(() => TestSnapshot.makeMemory()),
            () =>
              Effect.sync(() => {
                closed++
                if (failure === "flush") throw new Error("flush")
              })
          )
        )
        const workers = makeMemoryWorkers({
          specs: { a: passingSpec("a"), b: passingSpec("b") },
          onRun: ({ module }) => {
            if (failure === "client" && module.url === "a") throw new Error("client")
            return undefined
          },
          onClose: (id) => {
            if (failure === "shutdown" && id === 0) throw new Error("shutdown")
          }
        })
        const loader = Layer.succeed(TestLoader.Loader, {
          load: (url) => Effect.succeed(TestLoader.Fetch.make({ url, code: "" })),
          prefetch: (entry) => Effect.fail(new TestLoader.LoadError({ specifier: entry.url, cause: "prefetch" }))
        })
        const run = yield* TestRunner.run([
          { id: "a", snapshots, isolate: failure === "shutdown", loader: failure === "shutdown" ? loader : undefined },
          { id: "b", isolate: false }
        ], { maxWorkers: 1 }).pipe(Effect.provide(workers.layer))
        Assert.equals(run.files.map((file) => file.status), ["failed", "passed"])
        const reason = Cause.pretty(Assert.present(run.files[0].failure))
        Assert.includes(reason, failure)
        if (failure === "shutdown") Assert.includes(reason, "prefetch")
        Assert.strictEquals(closed, 1)
        Assert.strictEquals(workers.stats().maxLive, 1)
        Assert.strictEquals(workers.stats().live, 0)
        Assert.strictEquals(workers.stats().spawned, 2)
      })
    }

    const poisonedWorkers = makeMemoryWorkers({
      specs: { "ok.ts": passingSpec("ok") },
      onRun: ({ module }) =>
        module.url === "crash.ts"
          ? Stream.fail(new RpcClientError({ reason: new WorkerReceiveError({ message: "dead" }) }))
          : undefined
    })

    yield* Test.test({
      label: "a worker whose file failed is not reused",
      layer: poisonedWorkers.layer
    })(function*() {
      const summary = TestReport.summarize(
        yield* TestRunner.run(
          [
            { id: "crash.ts", isolate: false },
            { id: "ok.ts", isolate: false }
          ],
          { maxWorkers: 1 }
        )
      )

      Assert.strictEquals(summary.passed, 1)
      Assert.strictEquals(summary.failed, 1)
      Assert.equals(poisonedWorkers.runs.map((run) => run.workerId), [0, 1])
      Assert.strictEquals(poisonedWorkers.stats().spawned, 2)
      Assert.strictEquals(poisonedWorkers.stats().closed, 2)
    })
  })

  yield* Test.suite("loaders")(function*() {
    const loaderAnswerWorkers = makeMemoryWorkers({
      specs: {
        "transformed:a.ts": passingSpec("a"),
        "b.ts": passingSpec("b")
      }
    })

    yield* Test.test({
      label: "a job's loader answers how its worker gets the file",
      layer: loaderAnswerWorkers.layer
    })(function*() {
      const customLoader = Layer.succeed(
        TestLoader.Loader,
        TestLoader.Loader.of({
          load: (specifier) =>
            Effect.succeed(TestLoader.Fetch.make({ url: `transformed:${specifier}`, code: "// code" }))
        })
      )

      const summary = TestReport.summarize(
        yield* TestRunner.run([
          { id: "a.ts", loader: customLoader },
          { id: "b.ts" }
        ], { maxWorkers: 1 })
      )

      Assert.strictEquals(summary.passed, 2)
      Assert.equals(
        loaderAnswerWorkers.runs[0].module,
        TestLoader.Fetch.make({ url: "transformed:a.ts", code: "// code" })
      )
      Assert.equals(loaderAnswerWorkers.runs[1].module, TestLoader.Native.make({ url: "b.ts" }))
    })

    yield* Test.test("reusable workers overlap entry loading only after configuration and with both opt-ins")(
      function*() {
        for (const [worker, loader] of [[true, true], [true, false], [false, true]] as const) {
          const started = Promise.withResolvers<void>()
          const events: Array<string> = []
          const workers = makeMemoryWorkers({
            loadDuringSpawn: worker,
            onSpawn: () => {
              events.push("spawn")
              started.resolve()
            },
            // No suite end to trigger queued preparation of the second file.
            onRun: () => Stream.empty
          })
          const layer = Layer.effect(
            TestLoader.Loader,
            Effect.sync(() => {
              events.push("configured")
              return TestLoader.Loader.of({
                loadDuringSpawn: loader,
                load: (url) =>
                  Effect.promise(async () => {
                    if (worker && loader) await started.promise
                    events.push(url)
                    return TestLoader.Fetch.make({ url, code: "" })
                  }),
                prefetch: (entry, { reused }) =>
                  Effect.sync(() => {
                    events.push(reused ? "warm" : "cold")
                    return entry
                  })
              })
            })
          )
          const jobs = ["a", "b"].map((id) => ({ id, loader: layer, isolate: false, timeout: "2 seconds" as const }))
          yield* TestRunner.run(jobs, { maxWorkers: 1 }).pipe(Effect.provide(workers.layer))
          Assert.equals(events, [
            "configured",
            ...(worker && loader ? ["spawn", "a"] : ["a", "spawn"]),
            "cold",
            "b",
            "warm"
          ])
          Assert.equals(workers.runs.map((run) => run.module.url), ["a", "b"])
          Assert.strictEquals(workers.stats().live, 0)
        }
      }
    )

    yield* Test.test("deferred loaders only overlap with their matching worker capability")(
      function*() {
        const key = {}
        const cases = [
          { workerKey: undefined, loaderKey: key, overlap: false },
          { workerKey: {}, loaderKey: key, overlap: false },
          { workerKey: key, loaderKey: undefined, overlap: false },
          { workerKey: key, loaderKey: key, overlap: true }
        ]
        for (const { workerKey, loaderKey, overlap } of cases) {
          const started = Promise.withResolvers<void>()
          const events: Array<string> = []
          const workers = makeMemoryWorkers({
            loadDuringSpawn: true,
            loadDuringSpawnKey: workerKey,
            onSpawn: () => {
              events.push("spawn")
              started.resolve()
            },
            onRun: () => Stream.empty
          })
          const loader = Layer.succeed(TestLoader.Loader, {
            loadDuringSpawn: true,
            loadDuringSpawnKey: loaderKey,
            ready: Effect.promise(async () => {
              if (overlap) await started.promise
              events.push("ready")
            }),
            load: (url) =>
              Effect.sync(() => {
                events.push(url)
                return TestLoader.Fetch.make({ url, code: "" })
              })
          })
          yield* TestRunner.run([{ id: "a", loader, isolate: false, timeout: "2 seconds" }], { maxWorkers: 1 }).pipe(
            Effect.provide(workers.layer)
          )
          Assert.equals(events, overlap ? ["spawn", "ready", "a"] : ["ready", "a", "spawn"])
        }
      }
    )

    yield* Test.test("deferred configuration precedes snapshots on both new and reused workers")(function*() {
      const key = {}
      const events: Array<string> = []
      const workers = makeMemoryWorkers({
        loadDuringSpawn: true,
        loadDuringSpawnKey: key,
        onSpawn: () => events.push("spawn"),
        onRun: () => Stream.empty
      })
      const loader = Layer.succeed(TestLoader.Loader, {
        loadDuringSpawn: true,
        loadDuringSpawnKey: key,
        ready: Effect.sync(() => {
          events.push("ready")
        }),
        load: (url) =>
          Effect.sync(() => {
            events.push(url)
            return TestLoader.Native.make({ url })
          })
      })
      const snapshots = Layer.effect(
        TestSnapshot.Store,
        Effect.acquireRelease(
          Effect.sync(() => {
            events.push("store")
            return TestSnapshot.makeMemory()
          }),
          () =>
            Effect.sync(() => {
              events.push("close")
            })
        )
      )
      const jobs = ["a", "b"].map((id) => ({ id, loader, snapshots, isolate: false }))
      yield* TestRunner.run(jobs, { maxWorkers: 1 }).pipe(Effect.provide(workers.layer))
      Assert.equals(events, ["spawn", "ready", "store", "a", "close", "ready", "store", "b", "close"])
    })

    yield* Test.test("failed configuration skips snapshots, keeps the cause and closes only speculative workers")(
      function*() {
        const key = {}
        const failure = new Error("configuration failed")
        const loader = Layer.succeed(TestLoader.Loader, {
          loadDuringSpawn: true,
          loadDuringSpawnKey: key,
          ready: Effect.fail(failure),
          load: () => Effect.die("unexpected load")
        })
        const snapshots = Layer.effect(TestSnapshot.Store, Effect.die("unexpected store"))
        for (const isolate of [false, true]) {
          const workers = makeMemoryWorkers({ loadDuringSpawn: true, loadDuringSpawnKey: key })
          const run = yield* TestRunner.run([{ id: "a", loader, snapshots, isolate }]).pipe(
            Effect.provide(workers.layer)
          )
          Assert.strictEquals(Cause.squash(Assert.present(run.files[0].failure)), failure)
          Assert.strictEquals(workers.stats().spawned, isolate ? 0 : 1)
          Assert.strictEquals(workers.stats().live, 0)
          Assert.strictEquals(workers.runs.length, 0)
        }
      }
    )

    yield* Test.test("a failed overlapping entry never runs and closes the new worker and store")(function*() {
      const workers = makeMemoryWorkers({ loadDuringSpawn: true })
      let closed = 0
      const snapshots = Layer.effect(
        TestSnapshot.Store,
        Effect.acquireRelease(
          Effect.sync(() => TestSnapshot.makeMemory()),
          () =>
            Effect.sync(() => {
              closed++
            })
        )
      )
      const loader = Layer.succeed(TestLoader.Loader, {
        loadDuringSpawn: true,
        load: (specifier) => Effect.fail(new TestLoader.LoadError({ specifier, cause: "bad transform" }))
      })
      const result = yield* TestRunner.run([{ id: "bad", loader, snapshots, isolate: false }]).pipe(
        Effect.provide(workers.layer)
      )
      Assert.includes(Cause.pretty(Assert.present(result.files[0].failure)), "bad transform")
      Assert.strictEquals(workers.runs.length, 0)
      Assert.strictEquals(workers.stats().spawned, 1)
      Assert.strictEquals(workers.stats().closed, 1)
      Assert.strictEquals(closed, 1)
    })

    yield* Test.test("an entry error interrupts a worker that has not completed startup")(function*() {
      const started = yield* Deferred.make<void>()
      let interrupted = false
      const workers = Layer.succeed(TestRunner.Workers, {
        capacity: 1,
        loadDuringSpawn: true,
        spawn: () =>
          Effect.andThen(
            Deferred.succeed(started, undefined),
            Effect.onInterrupt(Effect.never, () =>
              Effect.sync(() => {
                interrupted = true
              }))
          )
      })
      const loader = Layer.succeed(TestLoader.Loader, {
        loadDuringSpawn: true,
        load: (specifier) =>
          Effect.andThen(
            Deferred.await(started),
            Effect.fail(new TestLoader.LoadError({ specifier, cause: "entry transform failed" }))
          )
      })
      const result = yield* TestRunner.run([{ id: "bad", loader, isolate: false, timeout: "500 millis" }]).pipe(
        Effect.provide(workers)
      )
      Assert.includes(Cause.pretty(Assert.present(result.files[0].failure)), "entry transform failed")
      Assert.strictEquals(interrupted, true)
    })

    yield* Test.test("the file deadline interrupts an overlapping load and retires the worker")(function*() {
      const workers = makeMemoryWorkers({ loadDuringSpawn: true, specs: { b: passingSpec("b") } })
      let interrupted = false
      const loader = Layer.succeed(TestLoader.Loader, {
        loadDuringSpawn: true,
        load: (url) =>
          url === "a"
            ? Effect.onInterrupt(Effect.never, () =>
              Effect.sync(() => {
                interrupted = true
              }))
            : Effect.succeed(TestLoader.Native.make({ url }))
      })
      const run = yield* TestRunner.run([
        { id: "a", loader, isolate: false, timeout: "100 millis" },
        { id: "b", loader, isolate: false }
      ], { maxWorkers: 1 }).pipe(Effect.provide(workers.layer), withMicrotaskScheduler)
      Assert.equals(run.files.map((file) => file.status), ["failed", "passed"])
      Assert.includes(Cause.pretty(Assert.present(run.files[0].failure)), "Timeout of 100ms exceeded by the file")
      Assert.strictEquals(interrupted, true)
      Assert.strictEquals(workers.stats().spawned, 2)
      Assert.strictEquals(workers.stats().live, 0)
    })

    yield* Test.test("prefetch overlaps startup, observes reuse and finishes before Run")(function*() {
      const started = Promise.withResolvers<void>()
      const workers = makeMemoryWorkers({
        specs: { "a": passingSpec("a"), "b": passingSpec("b"), "c": passingSpec("c") },
        onSpawn: () => started.resolve()
      })
      const prepared: Array<string> = []
      const loader = Layer.succeed(TestLoader.Loader, {
        load: (url) => Effect.succeed(TestLoader.Fetch.make({ url, code: "" })),
        prefetch: (entry, { reused }) =>
          Effect.promise(async () => {
            if (reused) return entry
            await started.promise
            prepared.push(entry.url)
            return TestLoader.Fetch.make({ ...entry, metadata: "prepared" })
          })
      })
      const run = yield* TestRunner.run([
        { id: "a", loader, isolate: false },
        { id: "b", loader, isolate: false },
        { id: "c", loader }
      ], { maxWorkers: 1 }).pipe(Effect.provide(workers.layer))
      Assert.strictEquals(TestReport.summarize(run).passed, 3)
      Assert.equals(prepared, ["a", "b", "c"])
      Assert.equals(workers.runs.map((run) => run.module.metadata), ["prepared", "prepared", "prepared"])
    })

    yield* Test.test("prepares the next queued file after the current suite ends")(function*() {
      const timeline: Array<string> = []
      const workers = makeMemoryWorkers({
        specs: { "a": passingSpec("a"), "b": passingSpec("b") },
        onRun: ({ module }) => {
          timeline.push(`run:${module.url}`)
          return undefined
        }
      })
      const loader = Layer.succeed(TestLoader.Loader, {
        load: (url) => Effect.succeed(TestLoader.Fetch.make({ url, code: "" })),
        prefetch: (entry) =>
          Effect.sync(() => {
            timeline.push(`prefetch:${entry.url}`)
            return TestLoader.Fetch.make({ ...entry, metadata: "prepared" })
          })
      })
      yield* TestRunner.run([
        { id: "a", loader, isolate: false },
        { id: "b", loader, isolate: false }
      ], { maxWorkers: 1 }).pipe(Effect.provide(workers.layer))
      Assert.equals(timeline, ["prefetch:a", "run:a", "prefetch:b", "run:b"])
    })

    yield* Test.test("dynamic suites do not trigger speculative loads before the file root ends")(function*() {
      const early: Array<string> = []
      let active = true
      const loader = Layer.succeed(TestLoader.Loader, {
        load: (id) =>
          Effect.suspend(() => {
            if (active) early.push(id)
            return TestLoader.native.load(id)
          })
      })
      const root = Test.root({ concurrency: 1 })([
        Test.dynamic(Effect.succeed(Test.suite("made")([Test.test("inner")(Effect.void)]))),
        Test.test("last")(Effect.fail("bad"))
      ])
      const workers = makeMemoryWorkers({
        onRun: () =>
          TestExecutor.stream(root).pipe(Stream.mapEffect((event) =>
            Effect.gen(function*() {
              if (event._tag === "TestEnded" && event.result._tag === "Failed") {
                // Let the host process the previous batch while the root is still open.
                yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
                active = false
              }
              return yield* Effect.orDie(TestEventModule.serializeEvent(event, Schema.toCodecJson))
            })
          ))
      })
      const run = yield* TestRunner.run([{ id: "first" }, { id: "queued", loader }], { maxWorkers: 1, bail: 1 })
        .pipe(Effect.provide(workers.layer))
      Assert.equals(run.files.map((file) => file.status), ["failed", "skipped"])
      Assert.equals(early, [])
    })

    yield* Test.test("out-of-order completion loads each queued entry only once")(function*() {
      const loads: Array<string> = []
      const lastStarted = yield* Deferred.make<void>()
      const loader = Layer.succeed(TestLoader.Loader, {
        load: Effect.fnUntraced(function*(url) {
          loads.push(url)
          if (url === "a") yield* Deferred.await(lastStarted)
          if (url === "c") yield* Deferred.succeed(lastStarted, undefined)
          return TestLoader.Native.make({ url })
        })
      })
      const workers = makeMemoryWorkers({ specs: { a: passingSpec("a"), b: passingSpec("b"), c: passingSpec("c") } })
      const jobs = ["a", "b", "c"].map((id) => ({ id, loader, isolate: false }))
      const run = yield* TestRunner.run(jobs, { maxWorkers: 2 }).pipe(Effect.provide(workers.layer))
      Assert.strictEquals(TestReport.summarize(run).passed, 3)
      Assert.equals(loads.sort(), ["a", "b", "c"])
    })

    yield* Test.test("failed prefetch releases snapshots and never runs the entry")(function*() {
      const workers = makeMemoryWorkers()
      let closed = 0
      const snapshots = Layer.effect(
        TestSnapshot.Store,
        Effect.acquireRelease(
          Effect.sync(() => TestSnapshot.makeMemory()),
          () =>
            Effect.sync(() => {
              closed++
            })
        )
      )
      const loader = Layer.succeed(TestLoader.Loader, {
        load: (url) => Effect.succeed(TestLoader.Fetch.make({ url, code: "" })),
        prefetch: (entry) => Effect.fail(new TestLoader.LoadError({ specifier: entry.url, cause: "prefetch" }))
      })
      const run = yield* TestRunner.run([
        { id: "a", loader, snapshots, isolate: false },
        { id: "b", loader, snapshots }
      ], { maxWorkers: 1 }).pipe(Effect.provide(workers.layer))
      Assert.equals(run.files.map((file) => file.status), ["failed", "failed"])
      Assert.strictEquals(closed, 2)
      Assert.strictEquals(workers.runs.length, 0)
      Assert.strictEquals(workers.stats().live, 0)
    })

    const releasesDuringRun: Array<number> = []
    let sharedReleases = 0
    const sharedLoaderWorkers = makeMemoryWorkers({
      specs: {
        "a.ts": Test.root("a")([Test.test("t")(Effect.sync(() => void releasesDuringRun.push(sharedReleases)))]),
        "b.ts": Test.root("b")([Test.test("t")(Effect.sync(() => void releasesDuringRun.push(sharedReleases)))])
      }
    })

    yield* Test.test({
      label: "a loader layer is built once for the jobs that share it and stays open until the run ends",
      layer: sharedLoaderWorkers.layer
    })(function*() {
      let builds = 0
      const sharedLoader = Layer.effect(
        TestLoader.Loader,
        Effect.acquireRelease(
          Effect.sync(() => {
            builds++
            return TestLoader.native
          }),
          () =>
            Effect.sync(() => {
              sharedReleases++
            })
        )
      )

      const summary = TestReport.summarize(
        yield* TestRunner.run(
          [
            { id: "a.ts", loader: sharedLoader },
            { id: "b.ts", loader: sharedLoader }
          ],
          { maxWorkers: 1 }
        )
      )

      Assert.strictEquals(summary.passed, 2)
      Assert.strictEquals(builds, 1)
      Assert.equals(releasesDuringRun, [0, 0])
      Assert.strictEquals(sharedReleases, 1)
    })

    const freshLoaderWorkers = makeMemoryWorkers({
      specs: { "a.ts": passingSpec("a"), "b.ts": passingSpec("b"), "c.ts": passingSpec("c") }
    })

    yield* Test.test({
      label: "Layer.fresh gives a job a loader of its own",
      layer: freshLoaderWorkers.layer
    })(function*() {
      let builds = 0
      let releases = 0
      const baseLoader = Layer.effect(
        TestLoader.Loader,
        Effect.acquireRelease(
          Effect.sync(() => {
            builds++
            return TestLoader.Loader.of({
              load: (specifier) => Effect.succeed(TestLoader.Native.make({ url: specifier }))
            })
          }),
          () =>
            Effect.sync(() => {
              releases++
            })
        )
      )

      const fresh = Layer.fresh(baseLoader)
      const summary = TestReport.summarize(
        yield* TestRunner.run(
          [
            { id: "a.ts", loader: baseLoader },
            { id: "b.ts", loader: fresh },
            { id: "c.ts", loader: fresh }
          ],
          { maxWorkers: 1 }
        )
      )

      Assert.strictEquals(summary.passed, 3)
      Assert.strictEquals(builds, 3)
      Assert.strictEquals(releases, 3)
      Assert.strictEquals(new Set(freshLoaderWorkers.runs.map((run) => run.loader)).size, 3)
    })

    const loaderPoolWorkers = makeMemoryWorkers({
      specs: {
        "a1.ts": passingSpec("a1"),
        "a2.ts": passingSpec("a2"),
        "b1.ts": passingSpec("b1")
      }
    })

    yield* Test.test({
      label: "workers are shared only between jobs with the same loader",
      layer: loaderPoolWorkers.layer
    })(function*() {
      const loaderA = Layer.succeed(
        TestLoader.Loader,
        TestLoader.Loader.of({ load: (url) => Effect.succeed(TestLoader.Native.make({ url })) })
      )
      const loaderB = Layer.succeed(
        TestLoader.Loader,
        TestLoader.Loader.of({ load: (url) => Effect.succeed(TestLoader.Native.make({ url })) })
      )

      const summary = TestReport.summarize(
        yield* TestRunner.run(
          [
            { id: "a1.ts", isolate: false, loader: loaderA },
            { id: "a2.ts", isolate: false, loader: loaderA },
            { id: "b1.ts", isolate: false, loader: loaderB }
          ],
          { maxWorkers: 1 }
        )
      )

      Assert.strictEquals(summary.passed, 3)
      Assert.strictEquals(loaderPoolWorkers.runs[0].workerId, loaderPoolWorkers.runs[1].workerId)
      Assert.notStrictEquals(loaderPoolWorkers.runs[0].workerId, loaderPoolWorkers.runs[2].workerId)
      Assert.strictEquals(loaderPoolWorkers.stats().spawned, 2)
    })

    const failingLoaderWorkers = makeMemoryWorkers({ specs: { "good.ts": passingSpec("good") } })

    yield* Test.test({
      label: "a file whose loader fails to build fails and the other files still run",
      layer: failingLoaderWorkers.layer
    })(function*() {
      const failingLoader: Layer.Layer<TestLoader.Loader, string> = Layer.effect(
        TestLoader.Loader,
        Effect.fail("loader failed to start")
      )

      const summary = TestReport.summarize(
        yield* TestRunner.run([
          { id: "bad.ts", loader: failingLoader },
          { id: "good.ts" }
        ])
      )

      Assert.strictEquals(summary.passed, 1)
      Assert.strictEquals(summary.failed, 1)
      Assert.hasTag(summary.failures[0], "File")
      Assert.strictEquals(summary.failures[0].file?.id, "bad.ts")
      Assert.includes(Cause.pretty(Assert.present(summary.failures[0].file?.failure)), "loader failed to start")
    })
  })

  yield* Test.suite("bail")(function*() {
    yield* Test.test("bail deduplicates suite failures within a job and resets for the next job")(function*() {
      const broken = Test.root([Test.dynamic(Effect.fail(1)), Test.dynamic(Effect.fail(2))])
      const workers = makeMemoryWorkers({
        specs: { "a.ts": broken, "b.ts": broken, "c.ts": passingSpec("c") }
      })
      const run = yield* TestRunner.run([{ id: "a.ts" }, { id: "b.ts" }, { id: "c.ts" }], {
        maxWorkers: 1,
        bail: 2
      }).pipe(Effect.provide(workers.layer))
      Assert.equals(run.files.map((file) => file.status), ["failed", "failed", "skipped"])
      Assert.strictEquals(TestReport.summarize(run).failed, 2)
    })

    const bailWorkers = makeMemoryWorkers({
      specs: {
        "first.ts": failingSpec("first"),
        "second.ts": passingSpec("second"),
        "third.ts": passingSpec("third")
      }
    })

    yield* Test.test({
      label: "after bail failures no new file starts and listed unstarted files end skipped",
      layer: bailWorkers.layer
    })(function*() {
      const started: Array<string> = []
      const run = yield* TestRunner.run(
        [{ id: "first.ts" }, { id: "second.ts" }, { id: "third.ts" }],
        {
          maxWorkers: 1,
          bail: 1,
          onEvent: (event) =>
            Effect.sync(() => {
              if (event._tag === "FileStarted") started.push(event.id)
            })
        }
      )

      Assert.equals(started, ["first.ts"])
      const summary = TestReport.summarize(run)
      Assert.strictEquals(summary.failed, 1)
      Assert.strictEquals(summary.passed, 0)
      Assert.equals(run.files.map((file) => file.status), ["failed", "skipped", "skipped"])
    })
  })

  yield* Test.suite("output")(function*() {
    const runWithOutput = Effect.fnUntraced(function*(jobs: ReadonlyArray<TestRunner.Job>) {
      const workers = makeOutputWorkers()
      const outputs: Array<TestRunner.Output> = []
      yield* TestRunner.run(jobs, { onOutput: (output) => Effect.sync(() => void outputs.push(output)) }).pipe(
        Effect.provide(workers.layer)
      )
      return outputs.map(({ file, id, job, text }) => ({ text, job, id, file }))
    })

    yield* Test.test("an isolated worker's output, also while it closes, carries the job, id and file of its file")(
      function*() {
        const outputs = yield* runWithOutput([{ id: "a.ts", file: "test/a.ts" }, { id: "b.ts" }])
        Assert.equals(outputs, [
          { text: "runs a.ts\n", job: 0, id: "a.ts", file: "test/a.ts" },
          { text: "closes\n", job: 0, id: "a.ts", file: "test/a.ts" },
          { text: "runs b.ts\n", job: 1, id: "b.ts", file: undefined },
          { text: "closes\n", job: 1, id: "b.ts", file: undefined }
        ])
      }
    )

    yield* Test.test("a reused worker's output moves to the next file, and has no file while it is idle")(function*() {
      const outputs = yield* runWithOutput([{ id: "a.ts", isolate: false }, { id: "b.ts", isolate: false }])
      Assert.equals(outputs, [
        { text: "runs a.ts\n", job: 0, id: "a.ts", file: undefined },
        { text: "runs b.ts\n", job: 1, id: "b.ts", file: undefined },
        { text: "closes\n", job: undefined, id: undefined, file: undefined }
      ])
    })

    yield* Test.test("a run without onOutput gives its workers no sink")(function*() {
      const workers = makeOutputWorkers()
      yield* TestRunner.run([{ id: "a.ts" }]).pipe(Effect.provide(workers.layer))
      yield* TestRunner.run([{ id: "a.ts" }], { onOutput: () => Effect.void }).pipe(Effect.provide(workers.layer))
      Assert.equals(workers.sinks, [false, true])
    })
  })

  yield* Test.suite("shard")(function*() {
    // `count` files under `root`, as `TestConfig.jobs` gives them
    const jobsUnder = (root: string, count: number): Array<TestRunner.Job> =>
      Array.from({ length: count }, (_, n) => ({ id: `${root}/test/f${n}.ts`, file: `test/f${n}.ts` }))
    const filesOf = (jobs: ReadonlyArray<TestRunner.Job>) => jobs.map((job) => job.file ?? job.id)
    const shardsOf = (jobs: ReadonlyArray<TestRunner.Job>, count: number) =>
      Array.from({ length: count }, (_, n) => filesOf(TestRunner.shard(jobs, { index: n + 1, count })))

    const splits = [
      { files: 0, count: 3 },
      { files: 1, count: 1 },
      { files: 2, count: 4 },
      { files: 10, count: 3 },
      { files: 37, count: 4 },
      { files: 100, count: 7 }
    ]
    for (const { count, files } of splits) {
      yield* Test.test(`${files} files in ${count} shards: each file once, in input order, sizes within one`)(
        function*() {
          const jobs = jobsUnder("/repo", files)
          const shards = shardsOf(jobs, count)
          Assert.sameMembers(shards.flat(), filesOf(jobs))
          const sizes = shards.map((shard) => shard.length)
          Assert.lessThanOrEqualTo(Math.max(...sizes) - Math.min(...sizes), 1)
          const order = filesOf(jobs)
          for (const shard of shards) {
            Assert.equals(shard, order.filter((file) => shard.includes(file)))
          }
        }
      )
    }

    yield* Test.test("all modules from one file stay together across different discovery orders")(function*() {
      const jobs = ["a", "b"].map((id) => ({ id, file: "guide.md" }))
      const first = TestRunner.shard(jobs, { index: 1, count: 2 })
      const second = TestRunner.shard(jobs.slice().reverse(), { index: 2, count: 2 })
      Assert.equals(first, jobs)
      Assert.equals(second, [])
    })

    yield* Test.test("the shards depend on the relative files, not the root or the input order")(function*() {
      const here = shardsOf(jobsUnder("/home/me/repo", 20), 4)
      const there = shardsOf(jobsUnder("/ci/build/42", 20).reverse(), 4)
      Assert.equals(there.map((shard) => shard.slice().sort()), here.map((shard) => shard.slice().sort()))
    })

    yield* Test.test("the split is pinned: files ordered by FNV-1a of their path, dealt out in turn")(function*() {
      // FNV-1a: a 1e1659ac, b ce388087, c 9bd059da, d 9e40d4fd, e 72545608
      const jobs = ["a", "b", "c", "d", "e"].map((name) => ({ id: `/repo/test/${name}.ts`, file: `test/${name}.ts` }))
      Assert.equals(shardsOf(jobs, 2), [["test/a.ts", "test/b.ts", "test/c.ts"], ["test/d.ts", "test/e.ts"]])
    })

    yield* Test.test("a job with no file is keyed by its id")(function*() {
      const jobs: Array<TestRunner.Job> = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]
      Assert.sameMembers(shardsOf(jobs, 2).flat(), ["a", "b", "c", "d"])
      Assert.equals(shardsOf(jobs, 2), shardsOf(jobs.slice().reverse(), 2).map((shard) => shard.reverse()))
    })

    yield* Test.test("count 1 is every job, as given")(function*() {
      const jobs = jobsUnder("/repo", 5)
      Assert.equals(TestRunner.shard(jobs, { index: 1, count: 1 }), jobs)
    })

    const shards = [
      { input: { index: 2, count: 4 }, valid: true },
      { input: { index: 1, count: 1 }, valid: true },
      { input: { index: 0, count: 4 }, valid: false },
      { input: { index: 5, count: 4 }, valid: false },
      { input: { index: 1, count: 0 }, valid: false },
      { input: { index: 1.5, count: 4 }, valid: false },
      { input: { index: 1, count: 2.5 }, valid: false }
    ]
    for (const { input, valid } of shards) {
      yield* Test.test(`Shard ${input.index}/${input.count} is ${valid ? "valid" : "rejected"}`)(function*() {
        Assert.strictEquals(Schema.is(TestRunner.Shard)(input), valid)
      })
    }
  })
})
