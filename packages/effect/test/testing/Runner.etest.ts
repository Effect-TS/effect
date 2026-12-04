import { assert } from "@effect/vitest"
import { Clock, Deferred, Duration, Effect, Fiber, Layer, Schema, Stream } from "effect"
import { RpcClientError } from "effect/rpc/RpcClientError"
import type * as RpcSerialization from "effect/rpc/RpcSerialization"
import {
  Test,
  type TestEvent,
  TestEvent as TestEventModule,
  TestExecutor,
  TestFailure,
  TestLoader,
  TestRpc,
  TestRunner,
  TestState
} from "effect/testing"
import { WorkerReceiveError } from "effect/workers/WorkerError"

interface RecordedRun {
  readonly workerId: number
  readonly module: TestLoader.Answer
  readonly loader: TestLoader.Loader["Service"]
  readonly options: TestExecutor.RunOptions | undefined
}

interface MemoryWorkersOptions {
  readonly capacity?: number | "unbounded"
  readonly specs?: Record<string, Test.Root>
  readonly onSpawn?: (workerId: number) => void
  readonly onClose?: (workerId: number) => void
  readonly onRun?: (
    context: RecordedRun
  ) => Stream.Stream<TestEvent.PartialEvent, TestLoader.LoadError | RpcClientError> | undefined
}

// In-memory `TestRunner.Workers` helper: runs `TestExecutor.stream` in process
// so the runner's scheduling, pooling, timeouts, loaders and bail logic can be
// tested deterministically without spawning OS threads or processes.
const makeMemoryWorkers = (options: MemoryWorkersOptions = {}) => {
  const codecFor = Schema.toCodecJson as RpcSerialization.CodecFor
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

      assert.strictEqual(events[0]._tag, "RunStarted")
      if (events[0]._tag === "RunStarted") {
        assert.deepStrictEqual(events[0].jobs, [
          { id: "a.ts", file: "/repo/a.ts", project: "unit" },
          { id: "b.ts", file: "/repo/b.ts", project: "unit" }
        ])
      }
      assert.strictEqual(events[events.length - 1]._tag, "RunEnded")

      for (const job of [0, 1]) {
        const jobEvents = events.filter((event) => "job" in event && event.job === job)
        assert.strictEqual(jobEvents[0]._tag, "FileStarted")
        assert.strictEqual(jobEvents[jobEvents.length - 1]._tag, "FileEnded")
        const innerTags = jobEvents.slice(1, -1).map((event) =>
          event._tag === "FileEvent" ? event.event._tag : event._tag
        )
        assert.deepStrictEqual(innerTags, [
          "Discovered",
          "SuiteStarted",
          "TestStarted",
          "TestEnded",
          "SuiteEnded"
        ])
      }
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
      label: "run returns the summary, passes every event to onEvent, and reports each file's project",
      layer: summaryWorkers.layer
    })(function*() {
      const started: Array<{ readonly id: string; readonly project: string | undefined }> = []
      const summary = yield* TestRunner.run(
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

      assert.deepStrictEqual(started, [
        { id: "unit.ts", project: "unit" },
        { id: "int.ts", project: "integration" }
      ])
      assert.strictEqual(summary.passed, 2)
      assert.strictEqual(summary.failed, 1)
      assert.strictEqual(summary.failures.length, 1)
      assert.strictEqual(summary.failures[0]._tag, "Test")
      assert.strictEqual(summary.failures[0].file.project, "integration")
    })

    const duplicateWorkers = makeMemoryWorkers({ specs: { "shared.ts": passingSpec("shared") } })

    yield* Test.test({
      label: "a file run by two jobs is reported as two files told apart by job index",
      layer: duplicateWorkers.layer
    })(function*() {
      let state = TestState.empty
      const summary = yield* TestRunner.run(
        [
          { id: "shared.ts", project: "threads" },
          { id: "shared.ts", project: "processes" }
        ],
        {
          onEvent: (event) =>
            Effect.sync(() => {
              state = TestState.update(state, event)
            })
        }
      )

      assert.strictEqual(summary.passed, 2)
      assert.strictEqual(summary.failed, 0)
      assert.strictEqual(state.files.size, 2)
      assert.strictEqual(state.files.get(0)?.id, "shared.ts")
      assert.strictEqual(state.files.get(0)?.project, "threads")
      assert.strictEqual(state.files.get(1)?.id, "shared.ts")
      assert.strictEqual(state.files.get(1)?.project, "processes")
    })

    const clockWorkers = makeMemoryWorkers({ specs: { "a.ts": passingSpec("a") } })

    yield* Test.test({
      label: "stamps run and file events with the live clock even under TestClock",
      layer: clockWorkers.layer
    })(function*() {
      assert.strictEqual(yield* Clock.currentTimeMillis, 0)

      const events: Array<TestEvent.RunEvent> = []
      yield* TestRunner.run([{ id: "a.ts" }], {
        onEvent: (event) => Effect.sync(() => void events.push(event))
      })

      const runnerEvents = events.filter((event) => event._tag !== "FileEvent")
      assert.isAbove(runnerEvents.length, 0)
      for (const event of runnerEvents) {
        assert.isAbove(event.timestamp, 1_000_000_000_000)
      }
    })
  })

  yield* Test.suite("failures and timeouts")(function*() {
    const loadWorkers = makeMemoryWorkers({ specs: { "good.ts": passingSpec("good") } })

    yield* Test.test({
      label: "a file that cannot be loaded fails and the other files still run",
      layer: loadWorkers.layer
    })(function*() {
      const summary = yield* TestRunner.run([
        { id: "missing.ts" },
        { id: "good.ts" }
      ])

      assert.strictEqual(summary.passed, 1)
      assert.strictEqual(summary.failed, 1)
      assert.strictEqual(summary.failures[0]._tag, "File")
      assert.strictEqual(summary.failures[0].file.id, "missing.ts")
      const loadFailure = TestFailure.failures(summary.failures[0].file.failure!)[0]
      assert.strictEqual(loadFailure?._tag, "LoadFailed")
      if (loadFailure?._tag === "LoadFailed") {
        assert.strictEqual(loadFailure.specifier, "missing.ts")
        assert.include(TestFailure.message(loadFailure), "missing.ts")
      }
    })

    const emptyWorkers = makeMemoryWorkers({
      specs: { "empty.ts": Test.root("empty")([]) }
    })

    yield* Test.test({
      label: "a file that exports no tests fails unless failOnNoTests is false",
      layer: emptyWorkers.layer
    })(function*() {
      const failed = yield* TestRunner.run([{ id: "empty.ts" }])
      assert.strictEqual(failed.passed, 0)
      assert.strictEqual(failed.failed, 1)
      assert.strictEqual(failed.failures[0]._tag, "Suite")
      if (failed.failures[0]._tag === "Suite") {
        assert.deepStrictEqual(TestFailure.failures(failed.failures[0].suite.failure!), [
          TestFailure.NoTestsFound.make({})
        ])
      }

      const allowed = yield* TestRunner.run([
        { id: "empty.ts", run: { failOnNoTests: false } }
      ])
      assert.strictEqual(allowed.passed, 0)
      assert.strictEqual(allowed.failed, 0)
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
      const summary = yield* TestRunner.run([{ id: "crash.ts" }], {
        onEvent: (event) => Effect.sync(() => void events.push(event))
      })

      const trace = events
        .filter((event) => "job" in event)
        .map((event) =>
          event._tag === "FileEvent"
            ? `${event.event._tag} ${"id" in event.event ? event.event.id : ""}`.trim()
            : event._tag
        )

      assert.deepStrictEqual(trace, [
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
      assert.strictEqual(summary.failed, 2)
      assert.deepStrictEqual(summary.failures.map((failure) => failure._tag), ["Test", "File"])
      const testFailure = summary.failures[0]
      if (testFailure._tag === "Test" && testFailure.test.result?._tag === "Failed") {
        assert.deepStrictEqual(TestFailure.failures(testFailure.test.result.cause), [
          TestFailure.Incomplete.make({})
        ])
      }
      const fileFailure = summary.failures[1]
      if (fileFailure._tag === "File") {
        const item = TestFailure.failures(fileFailure.file.failure!)[0]
        assert.strictEqual(item?._tag, "WorkerFailed")
        if (item?._tag === "WorkerFailed") {
          assert.include(item.message, "worker crashed")
        }
      }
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
      const summary = yield* TestRunner.run([{ id: "slow.ts", timeout: "30 millis" }], {
        onEvent: (event) => Effect.sync(() => void events.push(event))
      })

      const fileFailed = events.find((event) => event._tag === "FileFailed")
      assert.isDefined(fileFailed)
      if (fileFailed?._tag === "FileFailed") {
        const item = TestFailure.failures(fileFailed.cause)[0]
        assert.strictEqual(item?._tag, "TimedOut")
        if (item?._tag === "TimedOut") {
          assert.strictEqual(item.phase, "file")
          assert.isTrue(Duration.equals(item.timeout, Duration.millis(30)))
        }
      }
      const testEnded = events.find(
        (event) => event._tag === "FileEvent" && event.event._tag === "TestEnded"
      )
      assert.isDefined(testEnded)
      if (testEnded?._tag === "FileEvent" && testEnded.event._tag === "TestEnded") {
        assert.strictEqual(testEnded.event.result._tag, "Failed")
        if (testEnded.event.result._tag === "Failed") {
          assert.deepStrictEqual(TestFailure.failures(testEnded.event.result.cause), [
            TestFailure.Incomplete.make({})
          ])
        }
      }
      assert.strictEqual(summary.failures.some((failure) => failure._tag === "Test"), true)
      assert.strictEqual(summary.failures.some((failure) => failure._tag === "File"), true)
    })
  })

  yield* Test.suite("concurrency and worker pooling")(function*() {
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
      assert.strictEqual(capWorkers.stats().active, 2)
      yield* Deferred.succeed(capGate, undefined)
      const summary = yield* Fiber.join(fiber)

      assert.strictEqual(summary.passed, 4)
      assert.strictEqual(capWorkers.stats().maxActive, 2)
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
      assert.strictEqual(maxOverrideWorkers.stats().active, 2)
      yield* Deferred.succeed(maxGate, undefined)
      const summary = yield* Fiber.join(fiber)

      assert.strictEqual(summary.passed, 3)
      assert.strictEqual(maxOverrideWorkers.stats().maxActive, 2)
    })

    const isolatedWorkers = makeMemoryWorkers({
      specs: { "a.ts": passingSpec("a"), "b.ts": passingSpec("b"), "c.ts": passingSpec("c") }
    })

    yield* Test.test({
      label: "a job is isolated by default: each gets a fresh worker closed after it",
      layer: isolatedWorkers.layer
    })(function*() {
      const summary = yield* TestRunner.run(
        [{ id: "a.ts" }, { id: "b.ts" }, { id: "c.ts" }],
        { maxWorkers: 1 }
      )

      assert.strictEqual(summary.passed, 3)
      assert.deepStrictEqual(isolatedWorkers.runs.map((run) => run.workerId), [0, 1, 2])
      assert.strictEqual(isolatedWorkers.stats().spawned, 3)
      assert.strictEqual(isolatedWorkers.stats().closed, 3)
      assert.strictEqual(isolatedWorkers.stats().maxLive, 1)
    })

    const sharedWorkers = makeMemoryWorkers({
      specs: { "a.ts": passingSpec("a"), "b.ts": passingSpec("b"), "c.ts": passingSpec("c") }
    })

    yield* Test.test({
      label: "jobs with isolate: false share workers",
      layer: sharedWorkers.layer
    })(function*() {
      const summary = yield* TestRunner.run(
        [
          { id: "a.ts", isolate: false },
          { id: "b.ts", isolate: false },
          { id: "c.ts", isolate: false }
        ],
        { maxWorkers: 1 }
      )

      assert.strictEqual(summary.passed, 3)
      assert.deepStrictEqual(sharedWorkers.runs.map((run) => run.workerId), [0, 0, 0])
      assert.strictEqual(sharedWorkers.stats().spawned, 1)
      assert.strictEqual(sharedWorkers.stats().closed, 1)
    })

    const defaultWorkers = makeMemoryWorkers({ specs: { "default.ts": passingSpec("default") } })
    const customWorkers = makeMemoryWorkers({ specs: { "custom.ts": passingSpec("custom") } })

    yield* Test.test({
      label: "a job runs on the workers of its own layer, others on the run's",
      layer: defaultWorkers.layer
    })(function*() {
      const summary = yield* TestRunner.run([
        { id: "default.ts" },
        { id: "custom.ts", workers: customWorkers.layer }
      ])

      assert.strictEqual(summary.passed, 2)
      assert.deepStrictEqual(defaultWorkers.runs.map((run) => run.module.url), ["default.ts"])
      assert.deepStrictEqual(customWorkers.runs.map((run) => run.module.url), ["custom.ts"])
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
      const summary = yield* TestRunner.run(
        [
          { id: "a.ts", isolate: false },
          { id: "b.ts", isolate: false, workers: evictWorkersB.layer }
        ],
        { maxWorkers: 1 }
      )

      assert.strictEqual(summary.passed, 2)
      assert.strictEqual(maxTotalLive, 1)
      assert.strictEqual(evictWorkersA.stats().closed, 1)
      assert.strictEqual(evictWorkersB.stats().closed, 1)
    })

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
      const summary = yield* TestRunner.run(
        [
          { id: "crash.ts", isolate: false },
          { id: "ok.ts", isolate: false }
        ],
        { maxWorkers: 1 }
      )

      assert.strictEqual(summary.passed, 1)
      assert.strictEqual(summary.failed, 1)
      assert.deepStrictEqual(poisonedWorkers.runs.map((run) => run.workerId), [0, 1])
      assert.strictEqual(poisonedWorkers.stats().spawned, 2)
      assert.strictEqual(poisonedWorkers.stats().closed, 2)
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

      const summary = yield* TestRunner.run([
        { id: "a.ts", loader: customLoader },
        { id: "b.ts" }
      ], { maxWorkers: 1 })

      assert.strictEqual(summary.passed, 2)
      assert.deepStrictEqual(
        loaderAnswerWorkers.runs[0].module,
        TestLoader.Fetch.make({ url: "transformed:a.ts", code: "// code" })
      )
      assert.deepStrictEqual(loaderAnswerWorkers.runs[1].module, TestLoader.Native.make({ url: "b.ts" }))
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

      const summary = yield* TestRunner.run(
        [
          { id: "a.ts", loader: sharedLoader },
          { id: "b.ts", loader: sharedLoader }
        ],
        { maxWorkers: 1 }
      )

      assert.strictEqual(summary.passed, 2)
      assert.strictEqual(builds, 1)
      assert.deepStrictEqual(releasesDuringRun, [0, 0])
      assert.strictEqual(sharedReleases, 1)
    })

    const freshLoaderWorkers = makeMemoryWorkers({
      specs: { "a.ts": passingSpec("a"), "b.ts": passingSpec("b") }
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

      const summary = yield* TestRunner.run(
        [
          { id: "a.ts", loader: baseLoader },
          { id: "b.ts", loader: Layer.fresh(baseLoader) }
        ],
        { maxWorkers: 1 }
      )

      assert.strictEqual(summary.passed, 2)
      assert.strictEqual(builds, 2)
      assert.strictEqual(releases, 2)
      assert.notStrictEqual(freshLoaderWorkers.runs[0].loader, freshLoaderWorkers.runs[1].loader)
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

      const summary = yield* TestRunner.run(
        [
          { id: "a1.ts", isolate: false, loader: loaderA },
          { id: "a2.ts", isolate: false, loader: loaderA },
          { id: "b1.ts", isolate: false, loader: loaderB }
        ],
        { maxWorkers: 1 }
      )

      assert.strictEqual(summary.passed, 3)
      assert.strictEqual(loaderPoolWorkers.runs[0].workerId, loaderPoolWorkers.runs[1].workerId)
      assert.notStrictEqual(loaderPoolWorkers.runs[0].workerId, loaderPoolWorkers.runs[2].workerId)
      assert.strictEqual(loaderPoolWorkers.stats().spawned, 2)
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

      const summary = yield* TestRunner.run([
        { id: "bad.ts", loader: failingLoader },
        { id: "good.ts" }
      ])

      assert.strictEqual(summary.passed, 1)
      assert.strictEqual(summary.failed, 1)
      assert.strictEqual(summary.failures[0]._tag, "File")
      assert.strictEqual(summary.failures[0].file.id, "bad.ts")
      assert.include(
        TestFailure.failures(summary.failures[0].file.failure!).map(TestFailure.message).join("\n"),
        "loader failed to start"
      )
    })
  })

  yield* Test.suite("bail")(function*() {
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
      let state = TestState.empty
      const summary = yield* TestRunner.run(
        [{ id: "first.ts" }, { id: "second.ts" }, { id: "third.ts" }],
        {
          maxWorkers: 1,
          bail: 1,
          onEvent: (event) =>
            Effect.sync(() => {
              state = TestState.update(state, event)
              if (event._tag === "FileStarted") started.push(event.id)
            })
        }
      )

      assert.deepStrictEqual(started, ["first.ts"])
      assert.strictEqual(summary.failed, 1)
      assert.strictEqual(summary.passed, 0)
      assert.strictEqual(state.files.get(0)?.status, "failed")
      assert.strictEqual(state.files.get(1)?.status, "skipped")
      assert.strictEqual(state.files.get(2)?.status, "skipped")
    })
  })
})
