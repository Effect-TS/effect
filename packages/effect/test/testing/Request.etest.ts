import { Cause, Duration, Effect, FileSystem, Layer, Path, PathFilter, Schema } from "effect"
import { Assert, Test, TestAnnotation } from "effect/testing"
import {
  TestConfig,
  TestDiscovery,
  TestExecutor,
  TestReport,
  TestRequest,
  TestRpc,
  TestRunner
} from "effect/testing/runner"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("./fixtures/", import.meta.url))

const configInput = TestConfig.make({
  projects: [
    { name: "math", files: "math-specs.ts" },
    { name: "reporter", files: "reporter/**/*.ts" }
  ]
})

const makeFileSystem = FileSystem.layerNoop({
  glob: (input, options) =>
    Effect.sync(() => {
      const filter = PathFilter.fromInput(input)
      const prefix = `${(options?.root ?? "/").replace(/\/+$/, "")}/`
      return ["math-specs.ts", "reporter/specs.ts"]
        .map((file) => `${root}${file}`)
        .filter((file) => file.startsWith(prefix) && !PathFilter.excludes(filter, file.slice(prefix.length)))
        .map((file) => file.slice(prefix.length))
    })
})

const services = Layer.mergeAll(makeFileSystem, Path.layer, TestRpc.layerWorkersInProcess())

const runWith = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | TestRunner.Workers>
) => Effect.provide(effect, services)

export default Test.root("TestRequest")(function*() {
  yield* Test.test("Request round-trips through JSON")(function*() {
    const codec = Schema.toCodecJson(TestRequest.Request)
    const value: TestRequest.Request = {
      projects: ["math"],
      paths: ["math-specs.ts"],
      select: { name: "adds", tags: ["unit"] },
      tests: [{ file: "math-specs.ts", labels: ["addition", "adds"] }],
      settings: { timeout: Duration.seconds(5), seed: 42 },
      bail: 1,
      updateSnapshots: "new"
    }
    const encoded = yield* Schema.encodeEffect(codec)(value)
    const decoded = yield* Schema.decodeUnknownEffect(codec)(encoded)
    Assert.equals(decoded.projects, value.projects)
    Assert.equals(decoded.tests, value.tests)
    Assert.strictEquals(decoded.settings?.seed, 42)
    Assert.equals(decoded.settings!.timeout!, Duration.seconds(5))
    Assert.strictEquals(decoded.bail, 1)
    Assert.strictEquals(decoded.updateSnapshots, "new")
  })

  yield* Test.test("direct requests and replay validate limits and shard bounds before discovery")(function*() {
    const config = yield* TestConfig.decode(configInput)
    for (const invalid of [{ bail: 0 }, { bail: 1.5 }, { shard: { index: 3, count: 2 } }]) {
      const start = yield* runWith(Effect.flip(TestRequest.jobs(config, invalid, { root })))
      const replay = yield* runWith(
        Effect.flip(TestRequest.replay(config, TestReport.empty, { root, replay: invalid }))
      )
      Assert.hasTag(start, "SchemaError")
      Assert.hasTag(replay, "SchemaError")
    }
  })

  yield* Test.test("jobs resolves projects, paths, tests by file+labels, and settings")(function*() {
    const config = yield* TestConfig.decode(configInput)
    const jobs = yield* runWith(
      TestRequest.jobs(
        config,
        {
          tests: [{ file: "math-specs.ts", labels: ["addition", "adds"] }],
          settings: { seed: 99 }
        },
        { root }
      )
    )
    Assert.strictEquals(jobs.length, 1)
    Assert.strictEquals(jobs[0].file, "math-specs.ts")
    Assert.equals(jobs[0].run?.select?.ids, [TestExecutor.idOf(["addition", "adds"])])
    Assert.strictEquals(jobs[0].run?.settings?.seed, 99)

    const run = yield* runWith(TestRunner.run(jobs))
    const summary = TestReport.summarize(run)
    Assert.equals([summary.passed, summary.failed], [1, 0])
  })

  yield* Test.suite("saved plans")(function*() {
    const project = "docs"
    const file = "guide.md"
    const law = TestExecutor.idOf(["law"])
    const entry = (id: string) => ({ id, file, project })
    const recorded = [entry("a"), entry("b")]
    const source = (
      id: string,
      job: number,
      seed: number,
      failed: boolean
    ): TestReport.File<TestAnnotation.Encoded> => ({
      ...entry(id),
      _tag: "File",
      job,
      status: failed ? "failed" : "passed",
      root: {
        _tag: "Test",
        id: law,
        labels: ["law"],
        settings: {},
        attempts: [],
        status: failed ? "failed" : "passed",
        result: failed ? { _tag: "Failed", cause: Cause.fail("bad") } : { _tag: "Succeeded" },
        annotations: { [TestAnnotation.seed.id]: seed }
      }
    })
    const run: TestReport.Run<TestAnnotation.Encoded> = {
      _tag: "Run",
      version: 1,
      status: "ended",
      files: [source("a", 0, 7, false), source("b", 1, 31, true)]
    }
    const docs = (...ids: Array<string>) => ({
      name: project,
      discover: TestDiscovery.make((base) => Effect.succeed(ids.map((id) => ({ id, file: base + "/" + file }))))
    })
    const broken = { name: "unused", discover: TestDiscovery.make(() => Effect.fail("unrelated")) }
    const request = { projects: [project] }

    yield* Test.test("replays in saved order and keeps seeds separate when modules share a source")(function*() {
      const config = yield* TestConfig.decode({ projects: [docs("b", "a"), broken] })
      const resolve = (replay: TestRequest.ReplayOptions) =>
        runWith(TestRequest.replay(config, run, { root, request, recorded, replay }))
      const pairs = (plan: TestRequest.ReplayPlan) => plan.jobs.map((job) => [job.id, job.run?.seeds?.[law]])
      Assert.equals(pairs(yield* resolve({})), [["a", 7], ["b", 31]])
      Assert.equals(pairs(yield* resolve({ failedOnly: true })), [["b", 31]])
      Assert.equals(pairs(yield* resolve({ rediscover: true })), [["b", 31], ["a", 7]])
      Assert.equals(pairs(yield* resolve({ settings: { seed: 51 } })), [["a", undefined], ["b", undefined]])
      const saved = [{ ...entry("b"), select: { ids: [law], tags: ["unit"] } }]
      const plan = yield* runWith(
        TestRequest.replay(config, run, { root, recorded: saved, replay: { select: { ids: [law] } } })
      )
      Assert.equals(plan.jobs[0].run?.select, saved[0].select)
      Assert.strictEquals(plan.jobs[0].id, "b")
    })

    yield* Test.test("uses portable paths only for unique jobs on both sides")(function*() {
      const one = yield* TestConfig.decode({ projects: [docs("moved")] })
      const both = yield* TestConfig.decode({ projects: [docs("new1", "new2")] })
      const single = { ...run, files: [run.files[0]] }
      const moved = yield* runWith(TestRequest.replay(one, single, { root, recorded: [entry("a")] }))
      Assert.strictEquals(moved.jobs[0].id, "moved")
      Assert.strictEquals(moved.jobs[0].run?.seeds?.[law], 7)
      const ambiguous = yield* Effect.flip(runWith(TestRequest.replay(both, single, { root, recorded: [entry("a")] })))
      Assert.hasTag(ambiguous, "NothingToReplayError")
      const stale = yield* Effect.flip(runWith(TestRequest.replay(one, run, { root, replay: { failedOnly: true } })))
      Assert.hasTag(stale, "NothingToReplayError")
    })

    yield* Test.test("reports missing failures unless deliberately excluded before discovery")(function*() {
      const config = yield* TestConfig.decode({ projects: [docs("b"), broken] })
      const missing = { ...source("old", 0, 9, true), file: "gone.md" }
      const previous = { ...run, files: [missing, run.files[1]] }
      const failed = (replay: TestRequest.ReplayOptions) =>
        runWith(TestRequest.replay(config, previous, { root, replay: { failedOnly: true, ...replay } }))
      const error = yield* Effect.flip(failed({}))
      Assert.hasTag(error, "NothingToReplayError")
      Assert.includes(error.message, "gone.md")
      for (const filter of [{ file }, { paths: ["guide"] }, { tests: [{ file, labels: ["law"] }] }]) {
        Assert.equals((yield* failed(filter)).jobs.map((job) => job.id), ["b"])
      }
      const stale = yield* Effect.flip(
        runWith(TestRequest.replay(config, previous, { root, recorded: [missing, entry("b")] }))
      )
      Assert.hasTag(stale, "NothingToReplayError")
    })

    yield* Test.test("keeps the saved shard, even when empty, and rediscovery partitions only once")(function*() {
      const config = yield* TestConfig.decode({ projects: [docs("a"), broken] })
      for (const index of [1, 2]) {
        const selected = { ...request, shard: { index, count: 2 } }
        const jobs = yield* runWith(TestRequest.jobs(config, selected, { root }))
        for (const rediscover of [false, true]) {
          const plan = yield* runWith(
            TestRequest.replay(config, run, { root, request: selected, recorded: jobs, replay: { rediscover } })
          )
          Assert.equals(plan.request.shard, selected.shard)
          Assert.equals(plan.jobs.map((job) => job.id), index === 1 ? ["a"] : [])
        }
      }
    })

    yield* Test.test("exact paths do not broaden positional fragment searches")(function*() {
      const config = yield* TestConfig.decode({
        projects: [{
          name: project,
          discover: TestDiscovery.make((base) =>
            Effect.succeed([
              { id: "a", file: base + "/guide.md" },
              { id: "b", file: base + "/sub/guide.md" },
              { id: "virtual" }
            ])
          )
        }]
      })
      const matches = (request: TestRequest.Request) =>
        Effect.map(runWith(TestRequest.jobs(config, request, { root })), (jobs) => jobs.map((job) => job.id))
      Assert.equals(yield* matches({ file }), ["a"])
      Assert.equals(yield* matches({ file: "virtual" }), ["virtual"])
      Assert.equals(yield* matches({ paths: [file] }), ["a", "b"])
      Assert.hasTag(yield* Effect.flip(matches({ file: "missing.md" })), "NoFilesMatchedError")
    })
  })

  yield* Test.test("a worker that drops the replay field selects no tests")(function*() {
    const config = yield* TestConfig.decode({
      projects: [{ name: "math", files: "math-specs.ts", run: { updateSnapshots: "all" } }]
    })
    const [job] = yield* runWith(TestRequest.jobs(config, {}, {
      root,
      checkReplay: {
        version: 1,
        project: "math",
        file: "math-specs.ts",
        id: TestExecutor.idOf(["addition", "adds"]),
        check: { kind: "property", fingerprint: "0000000000000000" },
        recipe: JSON.stringify([0, "0", 0, 1, [], "ReturnedFalse"])
      }
    }))
    const run = Assert.present(job.run)
    Assert.present(run.checkReplay)
    Assert.strictEquals(run.updateSnapshots, "none")
    const legacy = yield* runWith(TestRunner.run([{ ...job, run: { select: Assert.present(run.select) } }]))
    Assert.hasTag(TestReport.outcome(legacy), "NoSelection")
  })

  yield* Test.test("UnknownProjectError and NoFilesMatchedError list configured projects")(function*() {
    const config = yield* TestConfig.decode(configInput)
    const unknown = yield* Effect.flip(runWith(TestRequest.jobs(config, { projects: ["missing"] }, { root })))
    Assert.hasTag(unknown, "UnknownProjectError")
    Assert.includes(unknown.message, "math, reporter")

    const noFiles = yield* Effect.flip(runWith(TestRequest.jobs(config, { paths: ["does-not-exist"] }, { root })))
    Assert.hasTag(noFiles, "NoFilesMatchedError")
    Assert.includes(noFiles.message, "math (math-specs.ts)")
    Assert.includes(noFiles.message, "reporter (reporter/**/*.ts)")

    const badTarget = yield* Effect.flip(
      runWith(TestRequest.jobs(config, { tests: [{ file: "nope.ts", labels: ["a"] }] }, { root }))
    )
    Assert.hasTag(badTarget, "NoFilesMatchedError")
    Assert.includes(badTarget.message, `"nope.ts"`)
  })

  yield* Test.test("replay reuses the original request and recorded per-test seeds, or narrows to failures")(
    function*() {
      const config = yield* TestConfig.decode(configInput)
      const originalRequest: TestRequest.Request = { paths: ["reporter"] }
      const initialJobs = yield* runWith(TestRequest.jobs(config, originalRequest, { root }))
      const firstRun = yield* runWith(TestRunner.run(initialJobs))
      const drawn = Assert.present(TestReport.test(firstRun.files[0], ["reporter", "draws and fails"]))
      const recordedSeed = Assert.present(TestReport.seedOf(drawn))

      // Full replay: keeps original request and attaches recorded seeds in a single job
      const fullPlan = yield* runWith(TestRequest.replay(config, firstRun, { root, request: originalRequest }))
      Assert.strictEquals(fullPlan.jobs.length, 1)
      Assert.strictEquals(fullPlan.jobs[0].run?.seeds?.[drawn.id], recordedSeed)

      // Failed-only replay: one job selecting failed tests/suites with recorded seed
      const failedPlan = yield* runWith(
        TestRequest.replay(config, firstRun, { root, request: originalRequest, replay: { failedOnly: true } })
      )
      Assert.strictEquals(failedPlan.jobs.length, 1)
      Assert.strictEquals(failedPlan.jobs[0].run?.seeds?.[drawn.id], recordedSeed)
      const failedReplay = yield* runWith(TestRunner.run(failedPlan.jobs))
      const replayedDrawn = Assert.present(TestReport.test(failedReplay.files[0], ["reporter", "draws and fails"]))
      Assert.strictEquals(TestReport.seedOf(replayedDrawn), recordedSeed)

      // Explicit seed override replaces recorded per-test seeds
      const overridePlan = yield* runWith(
        TestRequest.replay(config, firstRun, {
          root,
          request: originalRequest,
          replay: { failedOnly: true, settings: { seed: 777 } }
        })
      )
      Assert.isUndefined(overridePlan.jobs[0].run?.seeds)
      Assert.strictEquals(overridePlan.jobs[0].run?.settings?.seed, 777)

      // NothingToReplayError when failedOnly is used on a passing run
      const passingJobs = yield* runWith(
        TestRequest.jobs(config, { paths: ["math"], select: { name: "adds" } }, { root })
      )
      const passingRun = yield* runWith(TestRunner.run(passingJobs))
      const nothing = yield* Effect.flip(
        runWith(TestRequest.replay(config, passingRun, { root, replay: { failedOnly: true } }))
      )
      Assert.hasTag(nothing, "NothingToReplayError")
    }
  )

  yield* Test.test("failed-only replay cannot replace the failed ids with a passing test")(function*() {
    const config = yield* TestConfig.decode(configInput)
    const jobs = yield* runWith(TestRequest.jobs(config, { paths: ["math"] }, { root }))
    const first = yield* runWith(TestRunner.run(jobs))
    const passing = ["addition", "adds"]
    const failed = ["divides by zero"]
    const target = { file: "math-specs.ts", labels: passing }
    for (
      const replay of [
        { failedOnly: true, tests: [target] },
        { failedOnly: true, select: { ids: [TestExecutor.idOf(passing)] } }
      ]
    ) {
      const error = yield* Effect.flip(runWith(TestRequest.replay(config, first, { root, replay })))
      Assert.hasTag(error, "NothingToReplayError")
    }
    const plan = yield* runWith(TestRequest.replay(config, first, {
      root,
      replay: { failedOnly: true, tests: [target, { ...target, labels: failed }] }
    }))
    Assert.equals(plan.jobs[0].run?.select?.ids, [TestExecutor.idOf(failed)])
  })

  yield* Test.test("failed-only replay keeps the overlap of a suite selection and failed descendants")(function*() {
    const config = yield* TestConfig.decode(configInput)
    const jobs = yield* runWith(TestRequest.jobs(config, { paths: ["reporter"] }, { root }))
    const first = yield* runWith(TestRunner.run(jobs))
    const plan = yield* runWith(TestRequest.replay(config, first, {
      root,
      replay: { failedOnly: true, tests: [{ file: "reporter/specs.ts", labels: ["reporter"] }] }
    }))
    Assert.sameMembers(Assert.present(plan.jobs[0].run?.select?.ids), Assert.present(TestReport.reruns(first)[0].ids))

    const labels = ["reporter", "broken cleanup", "passes before it"]
    const narrowed = yield* runWith(TestRequest.replay(config, first, {
      root,
      replay: { failedOnly: true, tests: [{ file: "reporter/specs.ts", labels }] }
    }))
    Assert.equals(narrowed.jobs[0].run?.select?.ids, [TestExecutor.idOf(labels)])
    const replayed = yield* runWith(TestRunner.run(narrowed.jobs))
    const summary = TestReport.summarize(replayed)
    Assert.strictEquals(summary.passed, 1)
    Assert.strictEquals(summary.failures.length, 1)
    Assert.hasTag(summary.failures[0], "Suite")
  })

  yield* Test.test("updateSnapshots threads into jobs and ReplayOptions overrides original")(function*() {
    const config = yield* TestConfig.decode(
      TestConfig.make({
        projects: [
          { name: "math", files: "math-specs.ts", run: { updateSnapshots: "none" } },
          { name: "reporter", files: "reporter/**/*.ts" }
        ]
      })
    )

    // Request.updateSnapshots overrides project run.updateSnapshots
    const jobsAll = yield* runWith(
      TestRequest.jobs(config, { paths: ["math"], updateSnapshots: "all" }, { root })
    )
    Assert.strictEquals(jobsAll[0].run?.updateSnapshots, "all")

    // Also threads through explicit `tests` target narrowing
    const jobsTargeted = yield* runWith(
      TestRequest.jobs(
        config,
        { tests: [{ file: "math-specs.ts", labels: ["addition", "adds"] }], updateSnapshots: "new" },
        { root }
      )
    )
    Assert.strictEquals(jobsTargeted[0].run?.updateSnapshots, "new")

    // Replay requires explicit permission to write snapshots
    const originalRequest: TestRequest.Request = { paths: ["reporter"], updateSnapshots: "new" }
    const initialJobs = yield* runWith(TestRequest.jobs(config, originalRequest, { root }))
    const firstRun = yield* runWith(TestRunner.run(initialJobs))

    const inheritedFull = yield* runWith(
      TestRequest.replay(config, firstRun, { root, request: originalRequest })
    )
    Assert.strictEquals(inheritedFull.request.updateSnapshots, "none")
    Assert.strictEquals(inheritedFull.jobs[0].run?.updateSnapshots, "none")

    const overriddenFull = yield* runWith(
      TestRequest.replay(config, firstRun, {
        root,
        request: originalRequest,
        replay: { updateSnapshots: "all" }
      })
    )
    Assert.strictEquals(overriddenFull.request.updateSnapshots, "all")
    Assert.strictEquals(overriddenFull.jobs[0].run?.updateSnapshots, "all")

    const inheritedFailed = yield* runWith(
      TestRequest.replay(config, firstRun, {
        root,
        request: originalRequest,
        replay: { failedOnly: true }
      })
    )
    Assert.strictEquals(inheritedFailed.request.updateSnapshots, "none")
    Assert.strictEquals(inheritedFailed.jobs[0].run?.updateSnapshots, "none")

    const overriddenFailed = yield* runWith(
      TestRequest.replay(config, firstRun, {
        root,
        request: originalRequest,
        replay: { failedOnly: true, updateSnapshots: "none" }
      })
    )
    Assert.strictEquals(overriddenFailed.request.updateSnapshots, "none")
    Assert.strictEquals(overriddenFailed.jobs[0].run?.updateSnapshots, "none")
  })

  yield* Test.suite("shard")(function*() {
    const filesOf = (jobs: ReadonlyArray<TestRunner.Job>) => jobs.map((job) => job.file)
    const rows: ReadonlyArray<{
      readonly name: string
      readonly request: TestRequest.Request
      readonly count: number
      readonly expected: ReadonlyArray<string>
    }> = [
      { name: "splits every file", request: {}, count: 2, expected: ["math-specs.ts", "reporter/specs.ts"] },
      {
        name: "splits the files of the projects",
        request: { projects: ["math"] },
        count: 2,
        expected: ["math-specs.ts"]
      },
      {
        name: "splits the files of the paths",
        request: { paths: ["reporter"] },
        count: 3,
        expected: ["reporter/specs.ts"]
      }
    ]
    for (const row of rows) {
      yield* Test.test(`${row.name}, each in one shard, and a shard may have none`)(function*() {
        const config = yield* TestConfig.decode(configInput)
        const shards: Array<ReadonlyArray<string | undefined>> = []
        for (let index = 1; index <= row.count; index++) {
          const jobs = yield* runWith(
            TestRequest.jobs(config, { ...row.request, shard: { index, count: row.count } }, { root })
          )
          shards.push(filesOf(jobs))
        }
        Assert.sameMembers(shards.flat(), row.expected)
        Assert.isTrue(shards.some((shard) => shard.length === 0) === row.count > row.expected.length)
      })
    }

    yield* Test.test("no file matching is still NoFilesMatchedError with a shard")(function*() {
      const config = yield* TestConfig.decode(configInput)
      const error = yield* Effect.flip(
        runWith(TestRequest.jobs(config, { paths: ["nope"], shard: { index: 1, count: 2 } }, { root }))
      )
      Assert.hasTag(error, "NoFilesMatchedError")
    })

    yield* Test.test("a failed-only replay does not shard the original shard a second time")(function*() {
      const config = yield* TestConfig.decode(configInput)
      const request = { shard: { index: 2, count: 2 } }
      const original = yield* runWith(TestRequest.jobs(config, request, { root }))
      const first = yield* runWith(TestRunner.run(original))
      Assert.strictEquals(first.files[0].status, "failed")
      const plan = yield* runWith(TestRequest.replay(config, first, { root, request, replay: { failedOnly: true } }))
      Assert.equals(filesOf(plan.jobs), filesOf(original))
      Assert.isUndefined(plan.request.shard)
      const full = yield* runWith(TestRequest.replay(config, first, { root, request }))
      Assert.equals(full.request.shard, request.shard)
      Assert.equals(filesOf(full.jobs), filesOf(original))
    })

    yield* Test.test("a failed-only replay splits the files where something failed, and records the shard")(
      function*() {
        const config = yield* TestConfig.decode(configInput)
        const first = yield* runWith(TestRunner.run(yield* runWith(TestRequest.jobs(config, {}, { root }))))
        const failed = first.files.filter((file) => file.status === "failed").map((file) => file.file)
        Assert.greaterThan(failed.length, 0)
        const shards: Array<ReadonlyArray<string | undefined>> = []
        for (const index of [1, 2, 3]) {
          const plan = yield* runWith(
            TestRequest.replay(config, first, { root, replay: { failedOnly: true, shard: { index, count: 3 } } })
          )
          Assert.equals(plan.request.shard, { index, count: 3 })
          shards.push(filesOf(plan.jobs))
        }
        Assert.sameMembers(shards.flat(), failed)
      }
    )
  })
})
