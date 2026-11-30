import { assert, describe, it } from "@effect/vitest"
import { Cause, Deferred, Effect, Layer, Stream } from "effect"
import { RpcClientError } from "effect/rpc"
import { Test, TestRpc, TestRunner } from "effect/testing"

const boom = new Error("boom")

const inProcess = (files: Record<string, { readonly [name: string]: Test.Spec<never> }>) =>
  TestRpc.layerClientInProcess.pipe(
    Layer.provide(Layer.succeed(
      TestRpc.Loader,
      TestRpc.Loader.of({
        load: (file) =>
          Object.hasOwn(files, file)
            ? Effect.succeed(files[file])
            : Effect.fail(new TestRpc.LoadError({ file, cause: new Error("no such file") }))
      })
    ))
  )

const files = {
  "a.ts": { adds: Test.test("adds", () => {}) },
  "b.ts": {
    math: Test.suite("math", [Test.test("subtracts", () => {}), Test.test("divides", Effect.fail(boom))])
  }
}

const describeEvent = (event: TestRunner.Event) =>
  event._tag === "FileEvent"
    ? `${event.file}: ${event.event._tag} ${event.event.id}`
    : `${event._tag} ${event.file}`

describe("TestRunner", () => {
  it.effect("runs every file, reporting each one's events between FileStarted and FileEnded", () =>
    Effect.gen(function*() {
      const events = yield* Stream.runCollect(TestRunner.stream(["a.ts", "b.ts"], { concurrency: 1 }))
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
    }).pipe(Effect.provide(inProcess(files))))

  it.effect("run returns the summary of every file, and shows each event to onEvent", () =>
    Effect.gen(function*() {
      const seen: Array<string> = []
      const summary = yield* TestRunner.run(["a.ts", "b.ts"], {
        onEvent: (event) => Effect.sync(() => seen.push(event._tag))
      })
      assert.strictEqual(summary.passed, 2)
      assert.strictEqual(summary.failed, 1)
      const failure = summary.failures[0] as TestRunner.FileEvent
      assert.strictEqual(failure.file, "b.ts")
      assert.strictEqual(failure.event.id, "math/1")
      assert.strictEqual(seen.filter((tag) => tag === "FileEnded").length, 2)
    }).pipe(Effect.provide(inProcess(files))))

  it.effect("a file that can't be loaded fails, and the other files still run", () =>
    Effect.gen(function*() {
      const events = yield* Stream.runCollect(TestRunner.stream(["missing.ts", "a.ts"], { concurrency: 1 }))
      assert.deepStrictEqual(events.slice(0, 3).map(describeEvent), [
        "FileStarted missing.ts",
        "FileFailed missing.ts",
        "FileEnded missing.ts"
      ])
      const summary = events.reduce(TestRunner.summarize, TestRunner.emptySummary)
      assert.strictEqual(summary.passed, 1)
      assert.strictEqual(summary.failed, 1)
      const failure = summary.failures[0] as TestRunner.FileFailed
      assert.include(Cause.pretty(failure.cause), "no such file")
    }).pipe(Effect.provide(inProcess(files))))

  it.effect("a worker that fails keeps what its file reported, then the file fails", () =>
    Effect.gen(function*() {
      const events = yield* Stream.runCollect(TestRunner.stream(["a.ts"]))
      assert.deepStrictEqual(events.map(describeEvent), [
        "FileStarted a.ts",
        "a.ts: SuiteStarted ",
        "FileFailed a.ts",
        "FileEnded a.ts"
      ])
    }).pipe(Effect.provide(Layer.succeed(
      TestRpc.Client,
      TestRpc.Client.of({
        List: () => Effect.succeed([]),
        Run: () =>
          Stream.make({ _tag: "SuiteStarted" as const, id: "", labels: [] }).pipe(
            Stream.concat(
              Stream.fail(
                new RpcClientError.RpcClientError({
                  reason: new RpcClientError.RpcClientDefect({ message: "worker exited", cause: undefined })
                })
              )
            )
          )
      })
    ))))

  it.effect("files run at once by default", () =>
    Effect.gen(function*() {
      const bStarted = yield* Deferred.make<void>()
      const summary = yield* TestRunner.run(["a.ts", "b.ts"]).pipe(
        Effect.provide(inProcess({
          // a waits for b, so it only passes when both run at once
          "a.ts": { waits: Test.test("waits", Deferred.await(bStarted)) },
          "b.ts": { starts: Test.test("starts", Deferred.succeed(bStarted, undefined)) }
        }))
      )
      assert.strictEqual(summary.passed, 2)
    }))

  it.effect("list lists the suites and tests of each file", () =>
    Effect.gen(function*() {
      const listed = yield* TestRunner.list(["a.ts", "b.ts"])
      assert.deepStrictEqual(listed.map(({ file, nodes }) => `${file}: ${nodes.map((node) => node.id).join(",")}`), [
        "a.ts: ,adds",
        "b.ts: ,math,math/0,math/1"
      ])
    }).pipe(Effect.provide(inProcess(files))))
})
