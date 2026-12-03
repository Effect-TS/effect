import { assert } from "@effect/vitest"

import { Cause, Deferred, Effect, Layer, Stream } from "effect"

import { RpcClientError, RpcSerialization } from "effect/rpc"

import {
  Test,
  TestEvent,
  TestExecutor,
  TestLoader,
  type TestResult,
  TestRpc,
  TestRunner,
  TestServices,
  TestState
} from "effect/testing"

const boom = new Error("boom")

type Files = Record<string, {
  readonly [name: string]: Test.Spec<never>
}>

// A worker that runs files from memory
const workerOf = (files: Files) =>
  TestRpc.Client.of({
    codecFor: RpcSerialization.json.codecFor,
    Run: ({ module, options }) =>
      Object.hasOwn(files, module.url)
        ? Stream.mapEffect(
          TestExecutor.stream(files[module.url], options),
          (event) => Effect.orDie(TestEvent.serializeEvent(event, RpcSerialization.json.codecFor))
        )
        : Stream.fail(new TestLoader.LoadError({ specifier: module.url, cause: new Error("no such file") }))
  })

// Layers of workers, each spawning under a label, counting the workers that
// live at once
const counting = (files: Files) => {
  const stats = { spawned: [] as Array<string>, live: 0, peak: 0 }
  const workers = (label: string) =>
    Layer.succeed(TestRunner.Workers, {
      capacity: "unbounded",
      spawn: Effect.fnUntraced(function*() {
        stats.spawned.push(label)
        stats.live++
        stats.peak = Math.max(stats.peak, stats.live)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            stats.live--
          })
        )
        return workerOf(files)
      })
    })
  return { stats, workers }
}

const inMemory = (files: Files) => counting(files).workers("worker")

const job = (id: string, isolate = false): TestRunner.Job => ({ id, isolate })

const files: Files = {
  "a.ts": { adds: Test.test("adds")(Effect.void) },
  "b.ts": {
    math: Test.suite("math")([Test.test("subtracts")(Effect.void), Test.test("divides")(Effect.fail(boom))])
  }
}

const describeEvent = (event: TestEvent.RunEvent) =>
  event._tag === "RunStarted"
    ? `RunStarted ${event.jobs.map(({ id }) => id).join(" ")}`
    : event._tag === "RunEnded"
    ? "RunEnded"
    : event._tag === "FileEvent"
    ? `${event.id}: ${event.event._tag}${event.event._tag === "Discovered" ? "" : ` ${event.event.id}`}`
    : `${event._tag} ${event.id}`

const loaderOf = (load: TestLoader.Loader["Service"]["load"]) => Layer.succeed(TestLoader.Loader, { load })
const external = (specifier: string) => Effect.succeed(TestLoader.External.make({ url: specifier }))

// A loader layer that counts how often it was built and closed
const counted = () => {
  const stats = { built: 0, closed: 0 }
  const layer = Layer.effect(TestLoader.Loader)(Effect.gen(function*() {
    stats.built++
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stats.closed++
      })
    )
    return TestLoader.Loader.of({ load: external })
  }))
  return { stats, layer }
}

export default Test.register(function*() {
  yield* Test.suite("TestRunner")(function*() {
    yield* Test.test({
      label: "lists the files of a run first, then reports each file's events between its start and end",
      local: inMemory(files)
    })(function*() {
      const events = yield* Stream.runCollect(TestRunner.stream([job("a.ts"), job("b.ts")], { maxWorkers: 1 }))
      assert.deepStrictEqual(events.map(describeEvent), [
        "RunStarted a.ts b.ts",
        "FileStarted a.ts",
        "a.ts: Discovered",
        "a.ts: SuiteStarted ",
        "a.ts: TestStarted adds",
        "a.ts: TestEnded adds",
        "a.ts: SuiteEnded ",
        "FileEnded a.ts",
        "FileStarted b.ts",
        "b.ts: Discovered",
        "b.ts: SuiteStarted ",
        "b.ts: SuiteStarted math",
        "b.ts: TestStarted math/0",
        "b.ts: TestEnded math/0",
        "b.ts: TestStarted math/1",
        "b.ts: TestEnded math/1",
        "b.ts: SuiteEnded math",
        "b.ts: SuiteEnded ",
        "FileEnded b.ts",
        "RunEnded"
      ])
    })

    yield* Test.test({
      label: "run returns the summary, shows each event to onEvent, and reports projects",
      local: inMemory(files)
    })(function*() {
      const started: Array<string | undefined> = []
      const summary = yield* TestRunner.run([{ ...job("a.ts"), project: "unit" }, job("b.ts")], {
        onEvent: (event) =>
          Effect.sync(() => {
            if (event._tag === "FileStarted") {
              started.push(event.project)
            }
          })
      })
      assert.strictEqual(summary.passed, 2)
      assert.strictEqual(summary.failed, 1)
      const failure = summary.failures[0]
      assert.strictEqual(failure.file.id, "b.ts")
      assert.strictEqual(failure._tag === "Test" && failure.test.id, "math/1")
      assert.sameMembers(started, ["unit", undefined])
    })

    yield* Test.test({
      label: "a file run by two jobs is two files of the run, told apart by job",
      local: inMemory(files)
    })(
      function*() {
        const events = yield* Stream.runCollect(TestRunner.stream([job("a.ts"), { ...job("a.ts"), project: "other" }]))
        const state = events.reduce(TestState.update, TestState.empty)
        assert.deepStrictEqual(
          [...state.files.values()].map((file) => [file.job, file.id, file.project, file.status]),
          [
            [0, "a.ts", undefined, "passed"],
            [1, "a.ts", "other", "passed"]
          ]
        )
        assert.strictEqual(TestState.summarize(state).passed, 2)
      }
    )

    yield* Test.test({
      label: "a file that can't be loaded fails, and the other files still run",
      local: inMemory(files)
    })(
      function*() {
        const events = yield* Stream.runCollect(TestRunner.stream([job("missing.ts"), job("a.ts")], { maxWorkers: 1 }))
        assert.deepStrictEqual(events.slice(1, 4).map(describeEvent), [
          "FileStarted missing.ts",
          "FileFailed missing.ts",
          "FileEnded missing.ts"
        ])
        const summary = TestState.summarize(events.reduce(TestState.update, TestState.empty))
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 1)
        assert.include(Cause.pretty(summary.failures[0].file.failure!), "no such file")
      }
    )

    yield* Test.test({ label: "the runner stamps the events of files with the live clock", local: inMemory(files) })(
      function*() {
        const before = Date.now()
        const events = yield* Stream.runCollect(TestRunner.stream([job("a.ts")]))
        const after = Date.now()
        const timestamps = events.map((event) => event._tag === "FileEvent" ? event.event.timestamp : event.timestamp)
        assert.isTrue(timestamps.every((timestamp) => timestamp >= before && timestamp <= after), String(timestamps))
      }
    )

    yield* Test.test({
      label: "when a worker fails, the tests and suites its file started end, then the file fails",
      local: Layer.succeed(
        TestRunner.Workers,
        TestRunner.Workers.of({
          capacity: 1,
          spawn: () =>
            Effect.succeed(TestRpc.Client.of({
              codecFor: RpcSerialization.json.codecFor,
              Run: () =>
                Stream.make({ _tag: "SuiteStarted" as const, id: "", labels: [], timestamp: 0 }, {
                  _tag: "TestStarted" as const,
                  id: "adds",
                  labels: ["adds"],
                  annotations: {},
                  timestamp: 0
                }).pipe(Stream.concat(Stream.fail(
                  new RpcClientError.RpcClientError({
                    reason: new RpcClientError.RpcClientDefect({ message: "worker exited", cause: undefined })
                  })
                )))
            }))
        })
      )
    })(function*() {
      const events = yield* Stream.runCollect(TestRunner.stream([job("a.ts")]))
      assert.deepStrictEqual(events.map(describeEvent), [
        "RunStarted a.ts",
        "FileStarted a.ts",
        "a.ts: SuiteStarted ",
        "a.ts: TestStarted adds",
        "a.ts: TestEnded adds",
        "a.ts: SuiteEnded ",
        "FileFailed a.ts",
        "FileEnded a.ts",
        "RunEnded"
      ])
      const ended = (events[4] as TestEvent.FileEvent).event as { readonly result: TestResult.Result }
      assert.strictEqual(ended.result._tag, "Failed")
      assert.include(Cause.pretty((ended.result as TestResult.Failure).cause), "did not finish: its file failed")
      assert.include(Cause.pretty((events[6] as TestEvent.FileFailed).cause), "worker exited")
    })

    yield* Test.test({
      label: "a file that takes longer than its timeout fails, and its tests end",
      local: Layer.mergeAll(inMemory({ "slow.ts": { hangs: Test.test("hangs")(Effect.never) } }), TestServices.live)
    })(function*() {
      const summary = yield* TestRunner.run([{ ...job("slow.ts"), timeout: "50 millis" }])
      assert.strictEqual(summary.failed, 2)
      const [test, file] = summary.failures
      assert.strictEqual(test._tag, "Test")
      assert.strictEqual(file._tag, "File")
      assert.include(Cause.pretty(file.file.failure!), "slow.ts took longer than 50ms")
    })

    yield* Test.test("files run at once, up to the capacity of the workers by default")(function*() {
      const bStarted = yield* Deferred.make<void>()
      const summary = yield* TestRunner.run([job("a.ts"), job("b.ts")]).pipe(Effect.provide(inMemory({
        // a waits for b, so it only passes when both run at once
        "a.ts": { waits: Test.test("waits")(Deferred.await(bStarted)) },
        "b.ts": { starts: Test.test("starts")(Deferred.succeed(bStarted, undefined)) }
      })))
      assert.strictEqual(summary.passed, 2)
    })

    yield* Test.suite("workers")(function*() {
      yield* Test.test("a job is isolated by default: it gets a fresh worker, closed after it")(function*() {
        const { stats, workers } = counting(files)
        yield* TestRunner.run([{ id: "a.ts" }, { id: "b.ts" }], { maxWorkers: 1 }).pipe(
          Effect.provide(workers("worker"))
        )
        assert.deepStrictEqual(stats.spawned, ["worker", "worker"])
        assert.strictEqual(stats.peak, 1)
        assert.strictEqual(stats.live, 0)
      })

      yield* Test.test("jobs that don't need isolation share workers")(function*() {
        const { stats, workers } = counting(files)
        yield* TestRunner.run([job("a.ts"), job("b.ts"), job("a.ts")], { maxWorkers: 1 }).pipe(
          Effect.provide(workers("worker"))
        )
        assert.deepStrictEqual(stats.spawned, ["worker"])
        assert.strictEqual(stats.live, 0)
      })

      yield* Test.test("a job runs on the workers of its own layer, others on the run's")(function*() {
        const { stats, workers } = counting(files)
        const processes = workers("process")
        yield* TestRunner.run([
          job("a.ts"),
          { ...job("b.ts"), workers: processes },
          { ...job("b.ts"), workers: processes }
        ], { maxWorkers: 1 }).pipe(Effect.provide(workers("thread")))
        assert.deepStrictEqual(stats.spawned, ["thread", "process"])
      })

      yield* Test.test("at most maxWorkers live: an idle worker of other workers closes to make room")(function*() {
        const { stats, workers } = counting(files)
        yield* TestRunner.run([
          job("a.ts"),
          { ...job("b.ts"), workers: workers("process") },
          job("a.ts")
        ], { maxWorkers: 1 }).pipe(Effect.provide(workers("thread")))
        assert.deepStrictEqual(stats.spawned, ["thread", "process", "thread"])
        assert.strictEqual(stats.peak, 1)
        assert.strictEqual(stats.live, 0)
      })

      yield* Test.test("a worker whose file failed is not reused")(function*() {
        const { stats, workers } = counting(files)
        yield* TestRunner.run([job("missing.ts"), job("a.ts")], { maxWorkers: 1 }).pipe(
          Effect.provide(workers("worker"))
        )
        assert.deepStrictEqual(stats.spawned, ["worker", "worker"])
      })
    })

    yield* Test.suite("loaders")(function*() {
      yield* Test.test({ label: "a job's loader answers how its worker gets the file", local: inMemory(files) })(
        function*() {
          const redirect = loaderOf((specifier) => external(specifier === "a.ts" ? "b.ts" : specifier))
          const summary = yield* TestRunner.run([{ ...job("a.ts"), loader: redirect }])
          assert.strictEqual(summary.passed, 1)
          assert.strictEqual(summary.failed, 1)
          assert.deepStrictEqual([summary.failures[0]._tag, summary.failures[0].file.id], ["Test", "a.ts"])
        }
      )

      yield* Test.test({
        label: "a loader layer is built once for the jobs that share it, and stays open until the run ends",
        local: inMemory(files)
      })(function*() {
        const { layer, stats } = counted()
        const seen: Array<typeof stats> = []
        const summary = yield* TestRunner.run([
          { ...job("a.ts"), loader: layer },
          { ...job("b.ts"), loader: layer },
          job("a.ts")
        ], {
          maxWorkers: 1,
          onEvent: (event) =>
            Effect.sync(() => {
              if (event._tag === "FileEnded") seen.push({ ...stats })
            })
        })
        assert.strictEqual(summary.passed, 3)
        assert.deepStrictEqual(seen, [{ built: 1, closed: 0 }, { built: 1, closed: 0 }, { built: 1, closed: 0 }])
        assert.deepStrictEqual(stats, { built: 1, closed: 1 })
      })

      yield* Test.test({ label: "Layer.fresh gives a job a loader of its own", local: inMemory(files) })(function*() {
        const { layer, stats } = counted()
        yield* TestRunner.run([
          { ...job("a.ts"), loader: layer },
          { ...job("b.ts"), loader: Layer.fresh(layer) }
        ], { maxWorkers: 1 })
        assert.deepStrictEqual(stats, { built: 2, closed: 2 })
      })

      yield* Test.test("workers are shared only between jobs with the same loader")(function*() {
        const { stats, workers } = counting(files)
        const other = loaderOf(external)
        yield* TestRunner.run([
          job("a.ts"),
          job("a.ts"),
          { ...job("b.ts"), loader: other },
          { ...job("b.ts"), loader: other }
        ], { maxWorkers: 1 }).pipe(Effect.provide(workers("worker")))
        assert.deepStrictEqual(stats.spawned, ["worker", "worker"])
      })

      yield* Test.test({
        label: "a file whose loader fails to build fails, and the other files still run",
        local: inMemory(files)
      })(function*() {
        const broken = Layer.effect(TestLoader.Loader)(Effect.fail(new Error("the loader did not start")))
        const summary = yield* TestRunner.run([{ ...job("a.ts"), loader: broken }, job("a.ts")], { maxWorkers: 1 })
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 1)
        assert.strictEqual(summary.failures[0]._tag, "File")
        assert.include(Cause.pretty(summary.failures[0].file.failure!), "the loader did not start")
      })
    })

    yield* Test.test({ label: "a file that exports no tests fails", local: inMemory({ "empty.ts": {} }) })(function*() {
      const summary = yield* TestRunner.run([job("empty.ts")])
      assert.strictEqual(summary.failed, 1)
      assert.strictEqual(summary.failures[0]._tag, "Suite")
    })

    yield* Test.test({
      label: "after bail failures, no new file starts, and the files it listed but did not start are skipped",
      local: inMemory(files)
    })(function*() {
      const events = yield* Stream.runCollect(
        TestRunner.stream([job("b.ts"), job("a.ts")], { maxWorkers: 1, bail: 1 })
      )
      assert.deepStrictEqual(events.filter((event) => event._tag === "FileStarted").map((event) => event.id), [
        "b.ts"
      ])
      const state = events.reduce(TestState.update, TestState.empty)
      assert.deepStrictEqual([...state.files.values()].map((file) => [file.id, file.status]), [
        ["b.ts", "failed"],
        ["a.ts", "skipped"]
      ])
      assert.isDefined(state.endedAt)
    })
  })
})
