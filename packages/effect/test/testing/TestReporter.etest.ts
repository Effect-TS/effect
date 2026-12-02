import { assert } from "@effect/vitest"

import { Cause, Data, Effect, Layer, Random, Schema, Stream } from "effect"

import { RpcSerialization } from "effect/rpc"

import {
  Test,
  TestConsole,
  TestEvent,
  TestExecutor,
  TestLoader,
  TestReporter,
  TestResult,
  TestRpc,
  TestRunner
} from "effect/testing"

import * as Assert from "node:assert/strict"

const files: Record<string, {
  readonly [name: string]: Test.Spec<never>
}> = {
  "/repo/a.test.ts": {
    adds: Test.test("adds", Effect.void),
    skipped: Test.test("skipped", Effect.void).pipe(Test.ignore)
  },
  "/repo/b.test.ts": {
    math: Test.suite("math", [Test.test("divides", Effect.fail(new Error("not a number")))])
  }
}

const workersFor = (
  files: Record<string, {
    readonly [name: string]: Test.Spec<never>
  }>
) =>
  // workers that run files from memory
  Layer.succeed(TestRunner.Workers, {
    capacity: "unbounded",
    spawn: () =>
      Effect.succeed(TestRpc.Client.of({
        codecFor: RpcSerialization.json.codecFor,
        Run: ({ module, options }) =>
          Object.hasOwn(files, module.url)
            ? Stream.mapEffect(
              TestExecutor.stream(files[module.url], options),
              (event) => Effect.orDie(TestEvent.serializeEvent(event, RpcSerialization.json.codecFor))
            )
            : Stream.fail(new TestLoader.LoadError({ specifier: module.url, cause: new Error("no such file") }))
      }))
  })

const workers = workersFor(files)

const job = (id: string): TestRunner.Job => ({ id, project: "unit", isolate: false })

class NotFound extends Data.TaggedError("NotFound")<{
  readonly id: number
}> {
}
const thrown = (f: () => void): unknown => {
  try {
    f()
  } catch (error) {
    return error
  }
}
// A cause as it arrives from a worker, over JSON
const crossed = (cause: Cause.Cause<unknown>) => {
  const codec = Schema.toCodecJson(TestResult.FailureCause)
  return Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(Schema.encodeSync(codec)(cause))))
}
const render = (
  cause: Cause.Cause<unknown>
) => [TestReporter.renderCause(cause), TestReporter.renderCause(crossed(cause))]

export const testReporter = Test.suite("TestReporter", [
  Test.test("console writes each file when it ends, with its failures, and the counts at the end", function*() {
    const reporter = yield* TestReporter.console({ root: "/repo" })
    const summary = yield* TestReporter.run(
      [job("/repo/a.test.ts"), job("/repo/b.test.ts"), job("/repo/missing.test.ts")],
      [reporter],
      { maxWorkers: 1 }
    )
    assert.strictEqual(summary.failed, 2)
    const lines = (yield* TestConsole.logLines).map(String)
    assert.strictEqual(lines.length, 4)
    assert.strictEqual(lines[0], "✓ [unit] a.test.ts (1 passed, 1 ignored)")
    assert.match(lines[1], /^✗ \[unit\] b\.test\.ts \(1 failed\)\n {2}✗ math › divides\n {6}Error: not a number/)
    assert.match(
      lines[2],
      /^✗ \[unit\] missing\.test\.ts \(1 failed\)\n {2}✗ the file failed to run\n.*no such file/s
    )
    assert.strictEqual(lines[3], "\nTests: 1 passed, 2 failed, 1 ignored")
  }).pipe(Test.provide(Layer.mergeAll(workers, TestConsole.layer))),
  Test.test("console counts the selected tests a file never reached as skipped", function*() {
    const reporter = yield* TestReporter.console({ root: "/repo" })
    yield* TestReporter.run([{ ...job("/repo/c.test.ts"), run: { bail: 1 } }], [reporter])
    const lines = (yield* TestConsole.logLines).map(String)
    assert.match(lines[0], /^✗ \[unit\] c\.test\.ts \(1 failed, 2 skipped\)\n/)
  }).pipe(Test.provide(Layer.mergeAll(
    workersFor({
      "/repo/c.test.ts": {
        bails: Test.test("bails", Effect.fail("nope")),
        never: Test.test("never", Effect.void),
        nor: Test.test("nor", Effect.void)
      }
    }),
    TestConsole.layer
  ))),
  Test.test("console writes the seed of a failed test that drew random values", function*() {
    const reporter = yield* TestReporter.console({ root: "/repo" })
    yield* TestReporter.run([job("/repo/random.test.ts")], [reporter])
    const [lines] = (yield* TestConsole.logLines).map(String)
    assert.include(lines, "✗ draws\n      nope\n      Seed: 7 (replay with Test.seed(7))")
    assert.notInclude(lines.slice(lines.indexOf("✗ draws nothing")), "Seed:")
  }).pipe(Test.provide(Layer.mergeAll(
    workersFor({
      "/repo/random.test.ts": {
        draws: Test.test("draws", Effect.andThen(Random.next, Effect.fail("nope"))).pipe(Test.seed(7)),
        nothing: Test.test("draws nothing", Effect.fail("nope"))
      }
    }),
    TestConsole.layer
  ))),
  Test.test("run shows every event and the summary to each reporter", function*() {
    const seen: Array<string> = []
    const recording = (name: string): TestReporter.Reporter => ({
      onEvent: (event) =>
        Effect.sync(() => {
          if (event._tag === "FileEnded") {
            seen.push(`${name} ${event.id}`)
          }
        }),
      onEnd: (summary) =>
        Effect.sync(() => {
          seen.push(`${name} end ${summary.passed}`)
        })
    })
    yield* TestReporter.run([job("/repo/a.test.ts")], [recording("first"), recording("second")])
    assert.deepStrictEqual(seen, [
      "first /repo/a.test.ts",
      "second /repo/a.test.ts",
      "first end 1",
      "second end 1"
    ])
  }).pipe(Test.provide(workers)),
  Test.test("console writes the output of failed tests, or of all or none of them", function*() {
    const logs: Record<string, {
      readonly [name: string]: Test.Spec<never>
    }> = {
      "/repo/logs.test.ts": {
        passes: Test.test("passes", Effect.log("all good")),
        fails: Test.test("fails", Effect.andThen(Effect.log("about to fail"), Effect.fail("nope")))
      }
    }
    // a TestConsole of its own for every run (the layer would be shared under it.effect)
    const run = Effect.fnUntraced(function*(output: "failed" | "all" | "none") {
      const reporter = yield* TestReporter.console({ root: "/repo", output })
      yield* TestReporter.run([job("/repo/logs.test.ts")], [reporter])
      return (yield* TestConsole.logLines).map(String)[0]
    }, Effect.provide(Layer.mergeAll(workersFor(logs), Layer.fresh(TestConsole.layer))))
    const failed = yield* run("failed")
    assert.include(failed, "✗ fails\n      nope\n      Output:\n        INFO: about to fail")
    assert.notInclude(failed, "all good")
    assert.include(yield* run("all"), "✓ passes\n      Output:\n        INFO: all good")
    assert.notInclude(yield* run("none"), "Output:")
  }),
  Test.suite("renderCause", [
    Test.test("renders an error's name and message, here and after crossing from a worker", function*() {
      for (const text of render(Cause.fail(new NotFound({ id: 1 })))) {
        assert.match(text, /^NotFound\n {2}at /)
      }
      const nodeAssertion = thrown(() => Assert.deepStrictEqual({ a: 1 }, { a: 2 }))
      for (const text of render(Cause.die(nodeAssertion))) {
        assert.match(text, /^AssertionError: /)
        assert.include(text, "+ actual - expected")
      }
    }),
    Test.test("renders causes, without stack frames of the runtime and Effect", function*() {
      const error = new Error("outer", { cause: new TypeError("inner") })
      for (const text of render(Cause.die(error))) {
        assert.match(text, /^Error: outer\n {2}at .*TestReporter\.etest\.ts/)
        assert.match(text, /Caused by: TypeError: inner/)
        assert.notMatch(text, /node:internal|\/effect\/src\//)
      }
    }),
    Test.test("renders other values formatted", function*() {
      assert.deepStrictEqual(render(Cause.fail("not a number")), ["not a number", "not a number"])
      assert.deepStrictEqual(render(Cause.fail({ code: 42 })), ["{\"code\":42}", "{\"code\":42}"])
      assert.strictEqual(TestReporter.renderCause(Cause.interrupt()), "interrupted")
    })
  ])
]) satisfies Test.Spec<never>
