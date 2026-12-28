import { NodeFileSystem, NodePath } from "@effect/platform-node"
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Path,
  PathFilter,
  Queue,
  Schema,
  Sink,
  Stdio,
  Stream,
  Terminal
} from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { Command } from "effect/cli"
import { ChildProcessSpawner } from "effect/process"
import { RpcSerialization } from "effect/rpc"
import { Assert, Test, TestAnnotation, TestSnapshot } from "effect/testing"
import {
  TestCommand,
  TestConfig,
  TestDiscovery,
  TestEvent,
  TestExecutor,
  TestMcp,
  TestReport,
  TestRpc,
  TestRunner,
  TestStore
} from "effect/testing/runner"
import { fileURLToPath } from "node:url"
import { assertFields } from "./support.ts"

const root = fileURLToPath(new URL("./fixtures/", import.meta.url))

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

const config = TestConfig.make({
  projects: [
    { name: "math", files: "math-specs.ts" },
    { name: "reporter", files: "reporter/**/*.ts" }
  ]
})

const baseServices = Layer.mergeAll(
  makeFileSystem,
  Path.layer,
  TestRpc.layerWorkersInProcess(),
  TestStore.layerMemory()
)

const makeSpecWorkers = (specs: Record<string, Test.Root>): Layer.Layer<TestRunner.Workers> => {
  const codecFor = Schema.toCodecJson
  return Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity: 4,
      spawn: (_loader, snapshots) =>
        Effect.succeed(TestRpc.Client.of({
          codecFor,
          Run: ({ job, module, options }) => {
            const store = job !== undefined ? snapshots?.(job) : undefined
            const events = TestExecutor.stream(specs[module.url]!, options)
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
}

const structuredOf = <A>(result: { readonly content: ReadonlyArray<any>; readonly structuredContent?: unknown }): A => {
  Assert.defined(result.structuredContent)
  const textBlock = result.content[0]
  Assert.strictEquals(textBlock?.type, "text")
  Assert.equals(JSON.parse(textBlock.text), result.structuredContent)
  return result.structuredContent as A
}

export default Test.root("TestMcp")(function*() {
  yield* Test.test(
    "registers the 12 tools and resource template, runs, replays, searches, shows, lists, and emits progress"
  )(function*() {
    const program = Effect.scoped(Effect.gen(function*() {
      const client = yield* McpTest.makeClient(TestMcp.layer(config, { root }), {
        protocols: [McpProtocol.v2025_11_25],
        name: TestMcp.serverName,
        instructions: TestMcp.instructions
      })

      const tools = yield* client.listTools()
      Assert.sameMembers(tools.tools.map((tool) => tool.name), [
        "accept_snapshots",
        "cancel_run",
        "list_runs",
        "obsolete_snapshots",
        "poll_run",
        "replay_run",
        "profile_run",
        "profile_tests",
        "run_tests",
        "search_run",
        "show_telemetry",
        "show_test"
      ])
      // a parameter says what it means, and a count or a duration is a plain JSON number
      const pollInput = JSON.stringify(tools.tools.find((tool) => tool.name === "poll_run")?.inputSchema)
      Assert.includes(pollInput, "How long to wait for a run still going")
      Assert.notIncludes(pollInput, "Infinity")
      const templates = yield* client.listResourceTemplates()
      Assert.equals(
        templates.resourceTemplates.map((template) => template.uriTemplate),
        ["effect-testing://runs/{run}"]
      )

      // run_tests with progress token
      const runResult = yield* client.callTool({
        name: "run_tests",
        arguments: { paths: ["reporter"] },
        _meta: { progressToken: "p1" }
      })
      Assert.isFalse(runResult.isError === true)
      const digest = structuredOf<TestMcp.DigestResponse>(runResult)
      Assert.strictEquals(digest.state, "ended")
      Assert.strictEquals(digest.counts.files, 1)
      Assert.greaterThan(digest.counts.failed, 0)
      Assert.strictEquals(digest.flaky.length, 1)

      // Progress notifications arrived
      const note = yield* Queue.take(client.notifications)
      Assert.strictEquals(note.method, "notifications/progress")
      Assert.strictEquals((note.payload as any).progressToken, "p1")

      // search_run filters by flaky and paginates
      const flakyRes = yield* client.callTool({
        name: "search_run",
        arguments: { run: digest.run, status: ["flaky"] }
      })
      const flakyPage = structuredOf<TestMcp.SearchRunResponse>(flakyRes)
      Assert.strictEquals(flakyPage.total, 1)
      Assert.equals(flakyPage.items[0].labels, ["reporter", "passes on its retry"])

      const pagedRes = yield* client.callTool({
        name: "search_run",
        arguments: { run: digest.run, limit: 2 }
      })
      const page1 = structuredOf<TestMcp.SearchRunResponse>(pagedRes)
      Assert.strictEquals(page1.items.length, 2)
      Assert.defined(page1.nextCursor)
      Assert.defined(page1.next)

      // show_test by file + labels returns full detail including earlier attempts
      const showRes = yield* client.callTool({
        name: "show_test",
        arguments: {
          run: digest.run,
          file: "reporter/specs.ts",
          labels: ["reporter", "fails every attempt"]
        }
      })
      const shown = structuredOf<TestMcp.ShowTestResponse>(showRes)
      Assert.hasTag(shown.detail, "Test")
      Assert.strictEquals(shown.detail.attempts.length, 2)

      // replay_run failedOnly preserves recorded seed
      const drawnFail = Assert.present(digest.failures.find((f) => f.labels?.includes("draws and fails")))
      const originalSeed = Assert.present(drawnFail.seed)
      const replayRes = yield* client.callTool({
        name: "replay_run",
        arguments: { run: digest.run, failedOnly: true }
      })
      const replayed = structuredOf<TestMcp.DigestResponse>(replayRes)
      Assert.strictEquals(replayed.state, "ended")
      const replayedDrawn = Assert.present(replayed.failures.find((f) => f.labels?.includes("draws and fails")))
      Assert.strictEquals(replayedDrawn.seed, originalSeed)

      // list_runs lists both runs newest first
      const listRes = yield* client.callTool({ name: "list_runs", arguments: {} })
      const listed = structuredOf<TestMcp.ListRunsResponse>(listRes)
      Assert.strictEquals(listed.total, 2)
      Assert.equals(listed.items.map((item) => item.id), [replayed.run, digest.run])

      // Resource effect-testing://runs/{run} returns full TestReport.Run JSON
      const resource = yield* client.readResource({ uri: `effect-testing://runs/${digest.run}` })
      const text = (resource.contents[0] as { readonly text: string }).text
      const decodedRun = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(TestReport.Run))(JSON.parse(text))
      Assert.hasTag(decodedRun, "Run")
      Assert.strictEquals(decodedRun.status, "ended")
      Assert.strictEquals(decodedRun.files.length, 1)

      // run_tests by explicit { file, labels }
      const targetRes = yield* client.callTool({
        name: "run_tests",
        arguments: { tests: [{ file: "math-specs.ts", labels: ["addition", "adds"] }] }
      })
      const targetDigest = structuredOf<TestMcp.DigestResponse>(targetRes)
      Assert.equals([targetDigest.counts.passed, targetDigest.counts.failed], [1, 0])

      // Errors explain what to do next
      const badProject = yield* client.callTool({ name: "run_tests", arguments: { projects: ["nope"] } })
      Assert.propertyEquals(badProject, "isError", true)
      Assert.includes((badProject.content[0] as { readonly text: string }).text, "math, reporter")

      const badRun = yield* client.callTool({ name: "poll_run", arguments: { run: "missing" } })
      Assert.propertyEquals(badRun, "isError", true)
      Assert.includes((badRun.content[0] as { readonly text: string }).text, "list_runs")

      const badShow = yield* client.callTool({
        name: "show_test",
        arguments: { run: digest.run, file: "reporter/specs.ts", labels: ["does-not-exist"] }
      })
      Assert.propertyEquals(badShow, "isError", true)
      Assert.includes((badShow.content[0] as { readonly text: string }).text, "search_run")
    }))

    yield* program.pipe(Effect.provide(baseServices))
  })

  yield* Test.test("serves JSON with built-in and custom binary annotations")(function*() {
    const { codecFor } = yield* RpcSerialization.RpcSerialization.pipe(
      Effect.provide(RpcSerialization.layerSchemaBinary())
    )
    yield* Effect.scoped(Effect.gen(function*() {
      const store = yield* TestStore.TestStore
      const seed = yield* Schema.encodeEffect(codecFor(TestAnnotation.seed.schema))(31)
      yield* store.save({
        id: "binary",
        createdAt: 1,
        request: {},
        run: {
          ...TestReport.empty,
          status: "ended",
          annotations: { [TestAnnotation.seed.id]: seed, custom: new Uint8Array([1, 2]) }
        }
      })
      const client = yield* McpTest.makeClient(TestMcp.layer(config, { root, codecFor }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const resource = yield* client.readResource({ uri: "effect-testing://runs/binary" })
      const text = (resource.contents[0] as { readonly text: string }).text
      const run = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(TestReport.Run))(JSON.parse(text))
      const annotations = Assert.present(run.annotations)
      Assert.strictEquals(yield* TestAnnotation.decode(annotations, TestAnnotation.seed, Schema.toCodecJson), 31)
      Assert.equals(annotations.custom, { _tag: "Uint8Array", base64: "AQI=" })
    })).pipe(Effect.provide(Layer.merge(baseServices, TestStore.layerMemory({ codecFor }))))
  })

  yield* Test.test("profiles an exact path and compares modules across job renumbering")(function*() {
    const spec = (span: string) => Test.root([Test.test("law")(Effect.withSpan(Effect.void, span))])
    const project = TestConfig.make({
      projects: [{
        name: "docs",
        discover: TestDiscovery.make(() =>
          Effect.succeed([
            { id: "outer", file: root + "law.ts" },
            { id: "inner", file: root + "sub/law.ts" }
          ])
        ),
        workers: makeSpecWorkers({ outer: spec("outer-only"), inner: spec("inner-only") })
      }]
    })
    yield* Effect.scoped(Effect.gen(function*() {
      const client = yield* McpTest.makeClient(TestMcp.layer(project, { root }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const settings = { telemetry: "always" }
      const { run } = structuredOf<TestMcp.DigestResponse>(
        yield* client.callTool({ name: "run_tests", arguments: { settings } })
      )
      const profile = structuredOf<TestMcp.ProfileTestsResponse>(
        yield* client.callTool({ name: "profile_tests", arguments: { run, file: "law.ts" } })
      )
      Assert.equals(profile.byName.rows.map((row) => row.name).filter((name) => name.endsWith("-only")), ["outer-only"])
      Assert.propertyEquals(
        yield* client.callTool({ name: "profile_tests", arguments: { run, file: ".ts" } }),
        "isError",
        true
      )
      const replay = structuredOf<TestMcp.DigestResponse>(
        yield* client.callTool({ name: "replay_run", arguments: { run, paths: ["sub/"], settings } })
      )
      const shown = structuredOf<TestMcp.ShowTelemetryResponse>(
        yield* client.callTool({
          name: "show_telemetry",
          arguments: { run: replay.run, job: 0, labels: ["law"], against: run }
        })
      )
      Assert.equals(shown.compare?.onlyBefore, [])
      Assert.equals(shown.compare?.onlyAfter, [])
    })).pipe(Effect.provide(baseServices))
  })

  yield* Test.test("continuations retain the filters, page size and snapshot preview scope")(function*() {
    const a = TestSnapshot.makeMemory({ oldA: "A" })
    const b = TestSnapshot.makeMemory({ oldB: "B" })
    const project = TestConfig.make({
      projects: [{
        name: "docs",
        discover: TestDiscovery.make(() =>
          Effect.succeed([
            { id: "a", file: root + "a.ts" },
            { id: "b", file: root + "b.ts" }
          ])
        ),
        snapshots: (path) => Layer.succeed(TestSnapshot.Store, path.endsWith("a.ts") ? a : b),
        workers: makeSpecWorkers({
          a: Test.root([
            Test.test("first")(Effect.void),
            Test.test("middle")(Effect.fail("bad")),
            Test.test("last")(Effect.void)
          ]),
          b: Test.root([Test.test("extra")(Effect.void)])
        })
      }]
    })
    yield* Effect.scoped(Effect.gen(function*() {
      const client = yield* McpTest.makeClient(TestMcp.layer(project, { root }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const follow = (name: string, hint: string | undefined) => {
        const args = Assert.present(hint).split("call " + name + "(")[1].split(")")[0]
        return client.callTool({ name, arguments: JSON.parse(args) })
      }
      const store = yield* TestStore.TestStore
      for (
        const [id, createdAt, status] of [["old", 1, "ended"], ["middle", 2, "stopped"], ["new", 3, "ended"]] as const
      ) {
        yield* store.save({ id, createdAt, request: {}, run: { ...TestReport.empty, status } })
      }
      const runs = structuredOf<TestMcp.ListRunsResponse>(
        yield* client.callTool({ name: "list_runs", arguments: { state: ["ended"], limit: 1 } })
      )
      Assert.equals(
        structuredOf<TestMcp.ListRunsResponse>(yield* follow("list_runs", runs.next)).items.map((r) => r.id),
        ["old"]
      )
      const { run } = structuredOf<TestMcp.DigestResponse>(yield* client.callTool({ name: "run_tests", arguments: {} }))
      const tests = structuredOf<TestMcp.SearchRunResponse>(
        yield* client.callTool({ name: "search_run", arguments: { run, file: "a.ts", status: ["passed"], limit: 1 } })
      )
      const next = structuredOf<TestMcp.SearchRunResponse>(yield* follow("search_run", tests.next))
      Assert.equals(next.items.map((item) => item.labels), [["last"]])
      Assert.strictEquals(next.remaining, 0)
      const preview = structuredOf<TestMcp.ObsoleteSnapshotsResponse>(
        yield* client.callTool({ name: "obsolete_snapshots", arguments: { run, files: ["a.ts"] } })
      )
      const removed = structuredOf<TestMcp.ObsoleteSnapshotsResponse>(yield* follow("obsolete_snapshots", preview.next))
      Assert.equals(removed.files, [{ file: "a.ts", keys: ["oldA"] }])
      Assert.equals(yield* a.keys, [])
      Assert.equals(yield* b.keys, ["oldB"])
    })).pipe(Effect.provide(baseServices))
  })

  yield* Test.test("profile_run, profile_tests and show_telemetry read the telemetry of a run")(function*() {
    const program = Effect.scoped(Effect.gen(function*() {
      const client = yield* McpTest.makeClient(TestMcp.layer(config, { root }), {
        protocols: [McpProtocol.v2025_11_25],
        name: TestMcp.serverName,
        instructions: TestMcp.instructions
      })
      // telemetry "always" keeps the spans of passed attempts too
      const digest = structuredOf<TestMcp.DigestResponse>(
        yield* client.callTool({
          name: "run_tests",
          arguments: { projects: ["math"], settings: { telemetry: "always" } }
        })
      )
      Assert.strictEquals(digest.state, "ended")

      const profile = structuredOf<TestMcp.ProfileRunResponse>(
        yield* client.callTool({ name: "profile_run", arguments: { run: digest.run, buckets: 3 } })
      )
      assertFields(profile.timeline, { files: 1, workers: 1, spawned: 1 })
      Assert.strictEquals(profile.timeline.buckets.length, 3)
      assertFields(profile.files.rows[0], { file: "math-specs.ts", project: "math", worker: 0 })
      Assert.isTrue(["import", "plan", "tests"].every((phase) => phase in profile.files.rows[0].phases))
      assertFields(profile.workers.rows[0], { worker: 0, files: 1, spawnReason: "isolate" })

      const tests = structuredOf<TestMcp.ProfileTestsResponse>(
        yield* client.callTool({ name: "profile_tests", arguments: { run: digest.run, file: "math-specs.ts" } })
      )
      Assert.someSatisfy(tests.byName.rows, (row) => row.name === "body" && row.count === 2)
      Assert.someSatisfy(tests.slowest.rows, (row) => row.owner?.startsWith("math-specs.ts") === true)

      const adds = { run: digest.run, file: "math-specs.ts", labels: ["addition", "adds"] }
      const shown = structuredOf<TestMcp.ShowTelemetryResponse>(
        yield* client.callTool({ name: "show_telemetry", arguments: { ...adds, span: 0, against: digest.run } })
      )
      Assert.strictEquals(shown.topology.rows[0].name, "adds")
      Assert.strictEquals(shown.span?.name, "adds")
      Assert.equals(shown.compare?.onlyBefore, [])
      Assert.equals(shown.compare?.onlyAfter, [])
      Assert.isTrue(shown.compare!.rows.every((row) => row.beforeCount === row.afterCount))

      const file = structuredOf<TestMcp.ShowTelemetryResponse>(
        yield* client.callTool({ name: "show_telemetry", arguments: { run: digest.run, job: 0 } })
      )
      Assert.strictEquals(file.topology.rows[0].name, "file")

      const missing = yield* client.callTool({
        name: "show_telemetry",
        arguments: { run: digest.run, job: 0, labels: ["nothing"] }
      })
      Assert.propertyEquals(missing, "isError", true)
    }))

    yield* program.pipe(Effect.provide(baseServices))
  })

  yield* Test.test("show_test returns the same property diagnostic as run_tests")(function*() {
    const spec = Test.root([
      Test.prop("law")([Schema.Array(Schema.Int)], ([xs]) => xs.length === 0, {
        seed: "roundtrip",
        size: 20,
        runs: 1,
        traceShrinks: true
      })
    ])
    const project = TestConfig.make({
      projects: [{
        name: "checks",
        discover: TestDiscovery.make(() => Effect.succeed([{ id: "check.ts", file: "check.ts" }])),
        workers: makeSpecWorkers({ "check.ts": spec })
      }]
    })
    yield* Effect.scoped(Effect.gen(function*() {
      const client = yield* McpTest.makeClient(TestMcp.layer(project, { root }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const run = structuredOf<TestMcp.DigestResponse>(
        yield* client.callTool({
          name: "run_tests",
          arguments: { waitMs: 10000 }
        })
      )
      const diagnostic = Assert.present(run.failures[0].error.diagnostic)
      Assert.equals(diagnostic.reduced, [[0]])
      Assert.strictEquals(diagnostic.trace?.length, 11)
      const shown = structuredOf<TestMcp.ShowTestResponse>(
        yield* client.callTool({
          name: "show_test",
          arguments: { run: run.run, file: "check.ts", labels: ["law"] }
        })
      )
      Assert.hasTag(shown.detail, "Test")
      Assert.equals(shown.detail.error?.diagnostic, diagnostic)
      Assert.strictEquals(shown.detail.error?.replay, run.failures[0].error.replay)
    })).pipe(Effect.provide(baseServices))
  })

  yield* Test.test("handles wait timeout, immediate queued answers, poll cancellation, and run cancellation")(
    function*() {
      const started = yield* Deferred.make<void>()
      const gate = yield* Deferred.make<void>()

      const slowSpec = Test.root("slow")(function*() {
        yield* Test.test("blocks")(function*() {
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(gate)
        })
      })
      const fastSpec = Test.root("fast")(function*() {
        yield* Test.test("ok")(Effect.void)
      })

      const customConfig = TestConfig.make({
        projects: [{
          name: "custom",
          discover: TestDiscovery.make(() =>
            Effect.succeed([
              { id: "slow.ts", file: "slow.ts" },
              { id: "fast.ts", file: "fast.ts" }
            ])
          ),
          workers: makeSpecWorkers({ "slow.ts": slowSpec, "fast.ts": fastSpec })
        }]
      })

      const program = Effect.scoped(Effect.gen(function*() {
        const client = yield* McpTest.makeClient(TestMcp.layer(customConfig, { root }), {
          protocols: [McpProtocol.v2025_11_25]
        })

        // 1. run_tests times out waiting (waitMs: 50), leaving the run going in the background
        const firstRes = yield* client.callTool({
          name: "run_tests",
          arguments: { paths: ["slow.ts"], waitMs: 50 }
        })
        const first = structuredOf<TestMcp.DigestResponse>(firstRes)
        Assert.strictEquals(first.state, "running")
        Assert.defined(first.next)
        yield* Deferred.await(started)

        // 2. Second run_tests queues and answers immediately with `behind`
        const secondRes = yield* client.callTool({
          name: "run_tests",
          arguments: { paths: ["fast.ts"], waitMs: 5000 }
        })
        const second = structuredOf<TestMcp.DigestResponse>(secondRes)
        Assert.strictEquals(second.state, "queued")
        Assert.equals(second.behind, [first.run])

        // 3. Cancelling a poll_run call only stops the wait; the run keeps running
        const pollFiber = yield* Effect.forkChild(
          client.callTool({ name: "poll_run", arguments: { run: first.run, waitMs: 10_000 } })
        )
        yield* Effect.yieldNow
        yield* Fiber.interrupt(pollFiber)

        const stillRunning = structuredOf<TestMcp.DigestResponse>(
          yield* client.callTool({ name: "poll_run", arguments: { run: first.run } })
        )
        Assert.strictEquals(stillRunning.state, "running")

        // 4. cancel_run stops the first run and lets the queued second run finish
        const cancelled = structuredOf<TestMcp.DigestResponse>(
          yield* client.callTool({ name: "cancel_run", arguments: { run: first.run } })
        )
        Assert.strictEquals(cancelled.state, "stopped")

        const finishedSecond = structuredOf<TestMcp.DigestResponse>(
          yield* client.callTool({ name: "poll_run", arguments: { run: second.run, waitMs: 5000 } })
        )
        Assert.strictEquals(finishedSecond.state, "ended")
        Assert.strictEquals(finishedSecond.counts.passed, 1)

        // 5. Cancelling a run_tests call stops the run it started
        const runStarted = yield* Deferred.make<void>()
        const blockSpec2 = Test.root("slow2")(function*() {
          yield* Test.test("blocks2")(function*() {
            yield* Deferred.succeed(runStarted, undefined)
            yield* Effect.never
          })
        })
        const cancelConfig = TestConfig.make({
          projects: [{
            name: "cancel",
            discover: TestDiscovery.make(() => Effect.succeed([{ id: "slow2.ts", file: "slow2.ts" }])),
            workers: makeSpecWorkers({ "slow2.ts": blockSpec2 })
          }]
        })
        const client2 = yield* McpTest.makeClient(TestMcp.layer(cancelConfig, { root }), {
          protocols: [McpProtocol.v2025_11_25]
        })
        const callFiber = yield* Effect.forkChild(
          client2.callTool({ name: "run_tests", arguments: { paths: ["slow2.ts"], waitMs: 10_000 } })
        )
        yield* Deferred.await(runStarted)
        yield* Fiber.interrupt(callFiber)

        // Wait briefly for cancellation cleanup to persist the stopped run
        let stoppedRun: TestStore.RunSummary | undefined
        for (let i = 0; i < 20; i++) {
          const listed = structuredOf<TestMcp.ListRunsResponse>(
            yield* client2.callTool({ name: "list_runs", arguments: {} })
          )
          if (listed.items[0]?.state === "stopped") {
            stoppedRun = listed.items[0]
            break
          }
          yield* Effect.sleep("25 millis").pipe(Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()))
        }
        Assert.strictEquals(stoppedRun?.state, "stopped")
      }))

      yield* program.pipe(Effect.provide(baseServices))
    }
  )

  yield* Test.test("poll_run answers when something new fails, unless it is told to wait for the end")(function*() {
    const fail = yield* Deferred.make<void>()
    const mixedSpec = Test.root("mixed")(function*() {
      yield* Test.test("fails when told to")(function*() {
        yield* Deferred.await(fail)
        return yield* Effect.fail("boom")
      })
      yield* Test.test("never ends")(Effect.never)
    })
    const mixedConfig = TestConfig.make({
      projects: [{
        name: "mixed",
        discover: TestDiscovery.make(() => Effect.succeed([{ id: "mixed.ts", file: "mixed.ts" }])),
        workers: makeSpecWorkers({ "mixed.ts": mixedSpec })
      }]
    })

    const program = Effect.scoped(Effect.gen(function*() {
      const client = yield* McpTest.makeClient(TestMcp.layer(mixedConfig, { root }), {
        protocols: [McpProtocol.v2025_11_25]
      })
      const poll = (args: Record<string, unknown>) =>
        Effect.map(client.callTool({ name: "poll_run", arguments: args }), structuredOf<TestMcp.DigestResponse>)

      const started = structuredOf<TestMcp.DigestResponse>(
        yield* client.callTool({ name: "run_tests", arguments: { waitMs: 0 } })
      )

      // told to wait for the end, it waits out its limit although a test fails meanwhile
      const patient = yield* Effect.forkChild(poll({ run: started.run, waitMs: 300, stopOnFailure: false }))
      // by default it answers as soon as the test fails, long before its limit
      const eager = yield* Effect.forkChild(poll({ run: started.run, waitMs: 60_000 }))
      yield* Effect.yieldNow
      yield* Deferred.succeed(fail, undefined)

      const answered = yield* Fiber.join(eager)
      Assert.strictEquals(answered.state, "running")
      Assert.equals(answered.failures.map((failure) => failure.labels), [["mixed", "fails when told to"]])
      Assert.strictEquals((yield* Fiber.join(patient)).state, "running")

      // a failure it already answered with is not new: the next poll waits again
      const again = yield* poll({ run: started.run, waitMs: 50 })
      Assert.strictEquals(again.state, "running")

      yield* client.callTool({ name: "cancel_run", arguments: { run: started.run } })
    }))

    yield* program.pipe(Effect.provide(baseServices))
  })

  yield* Test.test("TestCommand.make serves effect-mcp via the mcp subcommand over stdio")(function*() {
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()
    const stdin = yield* Queue.unbounded<Uint8Array, Cause.Done>()
    const responses = yield* Queue.unbounded<any>()

    const stdioLayer = Stdio.layerTest({
      stdin: Stream.fromQueue(stdin),
      stdout: () =>
        Sink.forEach((chunk) => {
          const text = typeof chunk === "string" ? chunk : decoder.decode(chunk)
          const lines = text.split("\n").filter((line) => line.trim().length > 0)
          return Effect.forEach(lines, (line) => Queue.offer(responses, JSON.parse(line)), { discard: true })
        })
    })
    const cliEnv = Layer.mergeAll(
      baseServices,
      stdioLayer,
      Layer.succeed(
        Terminal.Terminal,
        Terminal.make({
          columns: Effect.succeed(80),
          rows: Effect.succeed(24),
          size: Effect.die("unused"),
          readInput: Effect.die("unused"),
          readLine: Effect.die("unused"),
          display: () => Effect.void
        })
      ),
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, ChildProcessSpawner.make(() => Effect.die("unused")))
    )

    const write = (msg: unknown) => Queue.offer(stdin, encoder.encode(`${JSON.stringify(msg)}\n`))

    const serverFiber = yield* Effect.forkChild(
      Command.runWith(TestCommand.make(config, { root }), { version: "0" })(["mcp"]).pipe(Effect.provide(cliEnv))
    )

    yield* write({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" }
      }
    })
    const init = yield* Queue.take(responses)
    Assert.strictEquals(init.id, 1)
    Assert.strictEquals(init.result.serverInfo.name, "effect-mcp")
    Assert.includes(init.result.instructions, "run_tests")

    yield* write({ jsonrpc: "2.0", method: "notifications/initialized" })
    yield* write({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
    const tools = yield* Queue.take(responses)
    Assert.strictEquals(tools.id, 2)
    Assert.strictEquals(tools.result.tools.length, 12)

    // The default in this test shares stdout with the server.
    yield* write({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "run_tests", arguments: { projects: ["math"], waitMs: 5000 } }
    })
    const run = yield* Queue.take(responses)
    Assert.strictEquals(run.id, 3)
    Assert.includes(run.result.structuredContent.failures[0].error.message, "isolated worker output")

    yield* Queue.end(stdin)
    const exit = yield* Fiber.await(serverFiber)
    Assert.isTrue(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
  })

  yield* Test.test({
    label: "supports updateSnapshots, accept_snapshots, obsolete_snapshots, and show_test snapshot annotations",
    layer: Layer.merge(NodeFileSystem.layer, NodePath.layer)
  })(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* Effect.scoped(Effect.gen(function*() {
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-test-mcp-snaps-" })
      const specFile = path.join(dir, "snaps.test.ts")

      let value = "initial"
      let includeExtra = true
      const spec = Test.root("mcp-snaps")(function*() {
        yield* Test.test("renders")(function*() {
          yield* TestSnapshot.check(value)
        })
        yield* Test.test("extra")(function*() {
          if (includeExtra) {
            yield* TestSnapshot.check("extra-baseline")
          }
        })
      })

      const snapConfig = TestConfig.make({
        projects: [{
          name: "snaps",
          discover: TestDiscovery.make(() => Effect.succeed([{ id: specFile, file: specFile }])),
          workers: makeSpecWorkers({ [specFile]: spec })
        }]
      })

      const snapServices = Layer.mergeAll(
        Layer.succeed(FileSystem.FileSystem, fs),
        Layer.succeed(Path.Path, path),
        TestRpc.layerWorkersInProcess(),
        TestStore.layerMemory()
      )

      const client = yield* McpTest.makeClient(TestMcp.layer(snapConfig, { root: dir }), {
        protocols: [McpProtocol.v2025_11_25],
        name: TestMcp.serverName,
        instructions: TestMcp.instructions
      }).pipe(Effect.provide(snapServices))

      // 1. run_tests fails on missing snapshots and show_test includes snapshot results annotation
      const r1 = structuredOf<TestMcp.DigestResponse>(
        yield* client.callTool({ name: "run_tests", arguments: {} })
      )
      Assert.strictEquals(r1.counts.failed, 2)

      const shown = structuredOf<TestMcp.ShowTestResponse>(
        yield* client.callTool({
          name: "show_test",
          arguments: { run: r1.run, file: "snaps.test.ts", labels: ["mcp-snaps", "renders"] }
        })
      )
      Assert.hasTag(shown.detail, "Test")
      Assert.defined(shown.detail.annotations["effect/testing/SnapshotResults"])

      // 2. accept_snapshots writes baselines without re-running
      const accepted = structuredOf<TestMcp.AcceptSnapshotsResponse>(
        yield* client.callTool({ name: "accept_snapshots", arguments: { run: r1.run } })
      )
      Assert.strictEquals(accepted.run, r1.run)
      Assert.strictEquals(accepted.accepted, 2)
      Assert.equals(accepted.files, [{ file: "snaps.test.ts", accepted: 2 }])
      Assert.defined(accepted.next)

      // 3. replay_run failedOnly now passes
      const r2 = structuredOf<TestMcp.DigestResponse>(
        yield* client.callTool({ name: "replay_run", arguments: { run: r1.run, failedOnly: true } })
      )
      Assert.equals([r2.counts.passed, r2.counts.failed], [2, 0])

      // 4. Mutate value -> run_tests with updateSnapshots: "new" fails, replay_run with "all" updates
      value = "updated"
      const r3 = structuredOf<TestMcp.DigestResponse>(
        yield* client.callTool({ name: "run_tests", arguments: { updateSnapshots: "new" } })
      )
      Assert.equals([r3.counts.passed, r3.counts.failed], [1, 1])

      const r4 = structuredOf<TestMcp.DigestResponse>(
        yield* client.callTool({
          name: "replay_run",
          arguments: { run: r3.run, failedOnly: true, updateSnapshots: "all" }
        })
      )
      Assert.equals([r4.counts.passed, r4.counts.failed], [1, 0])

      // 5. Drop extra -> run_tests passes; obsolete_snapshots inspects and then removes
      includeExtra = false
      const r5 = structuredOf<TestMcp.DigestResponse>(
        yield* client.callTool({ name: "run_tests", arguments: {} })
      )
      Assert.equals([r5.counts.passed, r5.counts.failed], [2, 0])

      const obsInspect = structuredOf<TestMcp.ObsoleteSnapshotsResponse>(
        yield* client.callTool({ name: "obsolete_snapshots", arguments: { run: r5.run } })
      )
      Assert.strictEquals(obsInspect.run, r5.run)
      Assert.isFalse(obsInspect.removed)
      Assert.strictEquals(obsInspect.total, 1)
      Assert.equals(obsInspect.files, [{ file: "snaps.test.ts", keys: ["mcp-snaps › extra"] }])
      Assert.defined(obsInspect.next)

      const obsRemove = structuredOf<TestMcp.ObsoleteSnapshotsResponse>(
        yield* client.callTool({ name: "obsolete_snapshots", arguments: { run: r5.run, remove: true } })
      )
      Assert.isTrue(obsRemove.removed)
      Assert.strictEquals(obsRemove.total, 1)
      Assert.isUndefined(obsRemove.next)

      const obsAfter = structuredOf<TestMcp.ObsoleteSnapshotsResponse>(
        yield* client.callTool({ name: "obsolete_snapshots", arguments: { run: r5.run } })
      )
      Assert.strictEquals(obsAfter.total, 0)
      Assert.equals(obsAfter.files, [])
    }))
  })
})
