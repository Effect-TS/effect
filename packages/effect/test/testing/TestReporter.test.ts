import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { Test, TestConsole, TestReporter, TestRpc, TestRunner } from "effect/testing"

const files: Record<string, { readonly [name: string]: Test.Spec<never> }> = {
  "/repo/a.test.ts": { adds: Test.test("adds", () => {}), skipped: Test.test("skipped", () => {}).pipe(Test.ignore) },
  "/repo/b.test.ts": {
    math: Test.suite("math", [Test.test("divides", Effect.fail(new Error("not a number")))])
  }
}

const workers = TestRunner.layerWorkersInProcess.pipe(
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

const job = (file: string): TestRunner.Job => ({ file, project: "unit", worker: { kind: "inProcess", isolate: false } })

describe("TestReporter", () => {
  it.effect("console writes each file when it ends, with its failures, and the counts at the end", () =>
    Effect.gen(function*() {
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
    }).pipe(Effect.provide(Layer.mergeAll(workers, TestConsole.layer))))

  it.effect("run shows every event and the summary to each reporter", () =>
    Effect.gen(function*() {
      const seen: Array<string> = []
      const recording = (name: string): TestReporter.Reporter => ({
        onEvent: (event) =>
          Effect.sync(() => {
            if (event._tag === "FileEnded") seen.push(`${name} ${event.file}`)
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
    }).pipe(Effect.provide(workers)))
})
