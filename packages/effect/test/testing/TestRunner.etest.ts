import { assert } from "@effect/vitest"

import { Cause, Deferred, Effect, Layer, Stream } from "effect"

import { RpcClientError } from "effect/rpc"

import { Test, TestLoader, TestRpc, TestRunner } from "effect/testing"

const boom = new Error("boom")

type Files = Record<string, {
  readonly [name: string]: Test.Spec<never>
}>

const inProcess = (files: Files) =>
  TestRunner.layerWorkersInProcess(Layer.succeed(
    TestRpc.Importer,
    TestRpc.Importer.of({
      import: ({ url: file }) =>
        Object.hasOwn(files, file)
          ? Effect.succeed(files[file])
          : Effect.fail(new TestLoader.LoadError({ specifier: file, cause: new Error("no such file") }))
    })
  ))

// In-process workers for any spec, counting the workers that live at once
const counting = (files: Files) => {
  const stats = { spawned: [] as Array<string>, live: 0, peak: 0 }
  const layer = Layer.effect(
    TestRunner.Workers,
    Effect.gen(function*() {
      const base = yield* TestRunner.Workers
      return TestRunner.Workers.of({
        capacity: base.capacity,
        spawn: Effect.fnUntraced(function*(spec, loader) {
          stats.spawned.push(`${spec.kind}${spec.isolate ? " isolated" : ""}`)
          stats.live++
          stats.peak = Math.max(stats.peak, stats.live)
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              stats.live--
            })
          )
          return yield* base.spawn({ kind: "inProcess", isolate: spec.isolate }, loader)
        })
      })
    })
  ).pipe(Layer.provide(inProcess(files)))
  return { stats, layer }
}

const shared: TestRunner.WorkerSpec = { kind: "inProcess", isolate: false }

const job = (file: string, worker: TestRunner.WorkerSpec = shared): TestRunner.Job => ({ file, worker })

const files: Files = {
  "a.ts": { adds: Test.test("adds", () => {}) },
  "b.ts": {
    math: Test.suite("math", [Test.test("subtracts", () => {}), Test.test("divides", Effect.fail(boom))])
  }
}

const describeEvent = (event: TestRunner.Event) =>
  event._tag === "FileEvent"
    ? `${event.file}: ${event.event._tag} ${event.event.id}`
    : `${event._tag} ${event.file}`

export const testRunner = Test.suite("TestRunner", [
  Test.test("runs every job, reporting each file's events between FileStarted and FileEnded", function*() {
    const events = yield* Stream.runCollect(TestRunner.stream([job("a.ts"), job("b.ts")], { maxWorkers: 1 }))
    assert.deepStrictEqual(events.map(describeEvent), [
      "FileStarted a.ts",
      "a.ts: SuiteStarted ",
      "a.ts: TestStarted adds",
      "a.ts: TestEnded adds",
      "a.ts: SuiteEnded ",
      "FileEnded a.ts",
      "FileStarted b.ts",
      "b.ts: SuiteStarted ",
      "b.ts: SuiteStarted math",
      "b.ts: TestStarted math/0",
      "b.ts: TestEnded math/0",
      "b.ts: TestStarted math/1",
      "b.ts: TestEnded math/1",
      "b.ts: SuiteEnded math",
      "b.ts: SuiteEnded ",
      "FileEnded b.ts"
    ])
  }).pipe(Test.provide(inProcess(files))),
  Test.test("run returns the summary, shows each event to onEvent, and reports projects", function*() {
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
    const failure = summary.failures[0] as TestRunner.FileEvent
    assert.strictEqual(failure.file, "b.ts")
    assert.strictEqual(failure.event.id, "math/1")
    assert.sameMembers(started, ["unit", undefined])
  }).pipe(Test.provide(inProcess(files))),
  Test.test("a file that can't be loaded fails, and the other files still run", function*() {
    const events = yield* Stream.runCollect(TestRunner.stream([job("missing.ts"), job("a.ts")], { maxWorkers: 1 }))
    assert.deepStrictEqual(events.slice(0, 3).map(describeEvent), [
      "FileStarted missing.ts",
      "FileFailed missing.ts",
      "FileEnded missing.ts"
    ])
    const summary = events.reduce(TestRunner.summarize, TestRunner.emptySummary)
    assert.strictEqual(summary.passed, 1)
    assert.strictEqual(summary.failed, 1)
    assert.include(Cause.pretty((summary.failures[0] as TestRunner.FileFailed).cause), "no such file")
  }).pipe(Test.provide(inProcess(files))),
  Test.test("when a worker fails, the tests and suites its file started end, then the file fails", function*() {
    const events = yield* Stream.runCollect(TestRunner.stream([job("a.ts")]))
    assert.deepStrictEqual(events.map(describeEvent), [
      "FileStarted a.ts",
      "a.ts: SuiteStarted ",
      "a.ts: TestStarted adds",
      "a.ts: TestEnded adds",
      "a.ts: SuiteEnded ",
      "FileFailed a.ts",
      "FileEnded a.ts"
    ])
    const ended = (events[3] as TestRunner.FileEvent).event as {
      readonly result: Test.Success | Test.Failure
    }
    assert.strictEqual(ended.result._tag, "Failed")
    assert.include(Cause.pretty((ended.result as Test.Failure).cause), "did not finish: its file failed")
    assert.include(Cause.pretty((events[5] as TestRunner.FileFailed).cause), "worker exited")
  }).pipe(Test.provide(Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity: 1,
      spawn: () =>
        Effect.succeed(TestRpc.Client.of({
          Run: () =>
            Stream.make({ _tag: "SuiteStarted" as const, id: "", labels: [] }, {
              _tag: "TestStarted" as const,
              id: "adds",
              labels: ["adds"],
              annotations: Test.succeeded().annotations
            }).pipe(Stream.concat(Stream.fail(
              new RpcClientError.RpcClientError({
                reason: new RpcClientError.RpcClientDefect({ message: "worker exited", cause: undefined })
              })
            )))
        }))
    })
  ))),
  Test.test("a file that takes longer than its timeout fails, and its tests end", function*() {
    const summary = yield* TestRunner.run([{ ...job("slow.ts"), timeout: "50 millis" }])
    assert.strictEqual(summary.failed, 2)
    const [test, file] = summary.failures as [
      TestRunner.FileEvent,
      TestRunner.FileFailed
    ]
    assert.strictEqual(test.event._tag, "TestEnded")
    assert.include(Cause.pretty(file.cause), "slow.ts took longer than 50ms")
  }).pipe(Test.provide(inProcess({ "slow.ts": { hangs: Test.test("hangs", Effect.never) } }))).pipe(Test.live),
  Test.test("files run at once, up to the capacity of the workers by default", function*() {
    const bStarted = yield* Deferred.make<void>()
    const summary = yield* TestRunner.run([job("a.ts"), job("b.ts")]).pipe(Effect.provide(inProcess({
      // a waits for b, so it only passes when both run at once
      "a.ts": { waits: Test.test("waits", Deferred.await(bStarted)) },
      "b.ts": { starts: Test.test("starts", Deferred.succeed(bStarted, undefined)) }
    })))
    assert.strictEqual(summary.passed, 2)
  }),
  Test.suite("workers", [
    Test.test("an isolated job gets a fresh worker, closed after it", function*() {
      const { layer, stats } = counting(files)
      const isolated: TestRunner.WorkerSpec = { kind: "thread", isolate: true }
      yield* TestRunner.run([job("a.ts", isolated), job("b.ts", isolated)], { maxWorkers: 1 }).pipe(
        Effect.provide(layer)
      )
      assert.deepStrictEqual(stats.spawned, ["thread isolated", "thread isolated"])
      assert.strictEqual(stats.peak, 1)
      assert.strictEqual(stats.live, 0)
    }),
    Test.test("jobs that don't need isolation share workers with the same spec", function*() {
      const { layer, stats } = counting(files)
      const thread: TestRunner.WorkerSpec = { kind: "thread", isolate: false }
      yield* TestRunner.run([job("a.ts", thread), job("b.ts", thread), job("a.ts", thread)], { maxWorkers: 1 }).pipe(
        Effect.provide(layer)
      )
      assert.deepStrictEqual(stats.spawned, ["thread"])
      assert.strictEqual(stats.live, 0)
    }),
    Test.test("at most maxWorkers live: an idle worker of another spec closes to make room", function*() {
      const { layer, stats } = counting(files)
      yield* TestRunner.run([
        job("a.ts", { kind: "thread", isolate: false }),
        job("b.ts", { kind: "process", isolate: false }),
        job("a.ts", { kind: "thread", isolate: false })
      ], { maxWorkers: 1 }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(stats.spawned, ["thread", "process", "thread"])
      assert.strictEqual(stats.peak, 1)
      assert.strictEqual(stats.live, 0)
    }),
    Test.test("a worker whose file failed is not reused", function*() {
      const { layer, stats } = counting(files)
      const thread: TestRunner.WorkerSpec = { kind: "thread", isolate: false }
      yield* TestRunner.run([job("missing.ts", thread), job("a.ts", thread)], { maxWorkers: 1 }).pipe(
        Effect.provide(layer)
      )
      assert.deepStrictEqual(stats.spawned, ["thread", "thread"])
    }),
    Test.test("in the same process, other kinds of workers fail to spawn, failing their file", function*() {
      const summary = yield* TestRunner.run([job("a.ts", { kind: "thread", isolate: true })])
      assert.strictEqual(summary.failed, 1)
      assert.include(Cause.pretty((summary.failures[0] as TestRunner.FileFailed).cause), "Only \"inProcess\"")
    }).pipe(Test.provide(inProcess(files)))
  ]),
  Test.suite("loaders", function*() {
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

    return [
      Test.test("a job's loader answers how its worker gets the file", function*() {
        const redirect = loaderOf((specifier) => external(specifier === "a.ts" ? "b.ts" : specifier))
        const summary = yield* TestRunner.run([{ ...job("a.ts"), loader: redirect }])
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 1)
        assert.strictEqual((summary.failures[0] as TestRunner.FileEvent).file, "a.ts")
      }).pipe(Test.provide(inProcess(files))),
      Test.test("a loader layer is built once for the jobs that share it, and stays open until the run ends", function*() {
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
      }).pipe(Test.provide(inProcess(files))),
      Test.test("Layer.fresh gives a job a loader of its own", function*() {
        const { layer, stats } = counted()
        yield* TestRunner.run([
          { ...job("a.ts"), loader: layer },
          { ...job("b.ts"), loader: Layer.fresh(layer) }
        ], { maxWorkers: 1 })
        assert.deepStrictEqual(stats, { built: 2, closed: 2 })
      }).pipe(Test.provide(inProcess(files))),
      Test.test("workers are shared only between jobs with the same loader", function*() {
        const { layer, stats } = counting(files)
        const other = loaderOf(external)
        const thread: TestRunner.WorkerSpec = { kind: "thread", isolate: false }
        yield* TestRunner.run([
          job("a.ts", thread),
          job("a.ts", thread),
          { ...job("b.ts", thread), loader: other },
          { ...job("b.ts", thread), loader: other }
        ], { maxWorkers: 1 }).pipe(Effect.provide(layer))
        assert.deepStrictEqual(stats.spawned, ["thread", "thread"])
      }),
      Test.test("a file whose loader fails to build fails, and the other files still run", function*() {
        const broken = Layer.effect(TestLoader.Loader)(Effect.fail(new Error("the loader did not start")))
        const summary = yield* TestRunner.run([{ ...job("a.ts"), loader: broken }, job("a.ts")], { maxWorkers: 1 })
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 1)
        assert.include(Cause.pretty((summary.failures[0] as TestRunner.FileFailed).cause), "the loader did not start")
      }).pipe(Test.provide(inProcess(files)))
    ]
  }),
  Test.test("a file that exports no tests fails", function*() {
    const summary = yield* TestRunner.run([job("empty.ts")])
    assert.strictEqual(summary.failed, 1)
    const failure = summary.failures[0] as TestRunner.FileEvent
    assert.strictEqual(failure.event._tag, "SuiteFailed")
  }).pipe(Test.provide(inProcess({ "empty.ts": {} }))),
  Test.test("after bail failures, no new file starts", function*() {
    const events = yield* Stream.runCollect(TestRunner.stream([job("b.ts"), job("a.ts")], { maxWorkers: 1, bail: 1 }))
    assert.deepStrictEqual(events.filter((event) => event._tag === "FileStarted").map((event) => event.file), [
      "b.ts"
    ])
  }).pipe(Test.provide(inProcess(files)))
])
