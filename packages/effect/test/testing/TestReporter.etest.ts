import { assert } from "@effect/vitest"

import { Cause, Console, Context, Data, Effect, Layer, Schema } from "effect"

import { Test, TestConsole, TestLoader, TestReporter, TestRpc, TestRunner } from "effect/testing"

import * as Assert from "node:assert/strict"

const files: Record<string, {
  readonly [name: string]: Test.Spec<never>
}> = {
  "/repo/a.test.ts": { adds: Test.test("adds", () => {}), skipped: Test.test("skipped", () => {}).pipe(Test.ignore) },
  "/repo/b.test.ts": {
    math: Test.suite("math", [Test.test("divides", Effect.fail(new Error("not a number")))])
  }
}

const workersFor = (
  files: Record<string, {
    readonly [name: string]: Test.Spec<never>
  }>
) =>
  // workers in this process, getting files from memory
  Layer.succeed(TestRunner.Workers, {
    capacity: "unbounded",
    spawn: () =>
      Effect.map(
        Layer.build(TestRpc.layerClientInProcess.pipe(Layer.provide(Layer.succeed(
          TestRpc.Importer,
          TestRpc.Importer.of({
            import: ({ url: file }) =>
              Object.hasOwn(files, file)
                ? Effect.succeed(files[file])
                : Effect.fail(new TestLoader.LoadError({ specifier: file, cause: new Error("no such file") }))
          })
        )))),
        Context.get(TestRpc.Client)
      )
  })

const workers = workersFor(files)

const job = (file: string): TestRunner.Job => ({ file, project: "unit", isolate: false })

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
  Test.test("run shows every event and the summary to each reporter", function*() {
    const seen: Array<string> = []
    const recording = (name: string): TestReporter.Reporter => ({
      onEvent: (event) =>
        Effect.sync(() => {
          if (event._tag === "FileEnded") {
            seen.push(`${name} ${event.file}`)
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
        fails: Test.test("fails", Effect.andThen(Console.log("about to fail"), Effect.fail("nope")))
      }
    }
    // a TestConsole of its own for every run (the layer would be shared under it.effect)
    const run = Effect.fnUntraced(function*(output: "failed" | "all" | "none") {
      const reporter = yield* TestReporter.console({ root: "/repo", output })
      yield* TestReporter.run([job("/repo/logs.test.ts")], [reporter])
      return (yield* TestConsole.logLines).map(String)[0]
    }, Effect.provide(Layer.mergeAll(workersFor(logs), Layer.fresh(TestConsole.layer))))
    const failed = yield* run("failed")
    assert.include(failed, "✗ fails\n      nope\n      Output:\n        console.log: about to fail")
    assert.notInclude(failed, "all good")
    assert.include(yield* run("all"), "✓ passes\n      Output:\n        INFO: all good")
    assert.notInclude(yield* run("none"), "Output:")
  }),
  Test.suite("renderCause", function*() {
    class NotFound extends Data.TaggedError("NotFound")<{
      readonly id: number
    }> {
    }
    // An assertion error whose message does not show the values, as chai's
    class ChaiError extends Error {
      override name = "AssertionError"
      actual = 1
      expected = 2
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
      const codec = Schema.toCodecJson(Test.FailureCause)
      return Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(Schema.encodeSync(codec)(cause))))
    }
    const render = (
      cause: Cause.Cause<unknown>
    ) => [TestReporter.renderCause(cause), TestReporter.renderCause(crossed(cause))]
    return [
      Test.test("renders an error's name, message and own properties, here and after crossing from a worker", () => {
        for (const text of render(Cause.fail(new NotFound({ id: 1 })))) {
          assert.match(text, /^NotFound\nid: 1\n {2}at /)
        }
      }),
      Test.test("renders expected and received values that the message does not show", () => {
        for (const text of render(Cause.die(new ChaiError("expected 1 to equal 2")))) {
          assert.match(text, /^AssertionError: expected 1 to equal 2\nExpected: 2\nReceived: 1\n/)
        }
        const nodeAssertion = thrown(() => Assert.deepStrictEqual({ a: 1 }, { a: 2 }))
        for (const text of render(Cause.die(nodeAssertion))) {
          assert.include(text, "+ actual - expected")
          assert.notInclude(text, "Received:")
          assert.notInclude(text, "ERR_ASSERTION")
        }
      }),
      Test.test("renders causes, without stack frames of the runtime and Effect", () => {
        const error = new Error("outer", { cause: new TypeError("inner") })
        for (const text of render(Cause.die(error))) {
          assert.match(text, /^Error: outer\n {2}at .*TestReporter\.etest\.ts/)
          assert.match(text, /Caused by: TypeError: inner/)
          assert.notMatch(text, /node:internal|\/effect\/src\//)
        }
      }),
      Test.test("renders other values formatted", () => {
        assert.deepStrictEqual(render(Cause.fail("not a number")), ["not a number", "not a number"])
        assert.deepStrictEqual(render(Cause.fail({ code: 42 })), ["{\"code\":42}", "{\"code\":42}"])
        assert.strictEqual(TestReporter.renderCause(Cause.interrupt()), "interrupted")
      })
    ]
  })
])
