import { TestCli } from "@effect/test"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, FileSystem, Layer, Option, Path, PathFilter, Runtime } from "effect"
import { Test, TestConsole, TestRpc, TestRunner } from "effect/testing"
import { fileURLToPath } from "node:url"

const specs: Record<string, { readonly [name: string]: Test.Spec<never> }> = {
  "/repo/src/math.test.ts": {
    math: Test.suite("math", [
      Test.test("adds", () => {}),
      Test.test("divides", () => {}).pipe(Test.tag("slow"))
    ])
  },
  "/repo/src/strings.test.ts": { concat: Test.test("concatenates", Effect.fail("nope")) }
}

// A file system with a fixed tree: `exists` knows its files, and `glob` keeps
// the files the filter keeps
const fileSystem = (tree: Record<string, ReadonlyArray<string>>) =>
  Layer.mergeAll(
    FileSystem.layerNoop({
      exists: (file) => Effect.succeed(Object.values(tree).flat().includes(file)),
      glob: (input, options) =>
        Effect.succeed(
          (tree[options?.root ?? ""] ?? [])
            .map((file) => file.slice((options?.root ?? "").length + 1))
            .filter((file) => !PathFilter.excludes(PathFilter.fromInput(input), file))
        )
    }),
    Path.layer
  )

const repo = fileSystem({ "/repo": ["/repo/src/math.test.ts", "/repo/src/strings.test.ts", "/repo/README.md"] })

// In-process workers for any kind of spec, loading files with `load`
const workersWith = (load: (file: string) => { readonly [name: string]: Test.Spec<never> }) =>
  Layer.effect(
    TestRunner.Workers,
    Effect.gen(function*() {
      const base = yield* TestRunner.Workers
      return TestRunner.Workers.of({
        capacity: 1,
        spawn: (spec) => base.spawn({ kind: "inProcess", isolate: spec.isolate })
      })
    })
  ).pipe(
    Layer.provide(TestRunner.layerWorkersInProcess),
    Layer.provide(Layer.succeed(TestRpc.Loader, TestRpc.Loader.of({ load: (file) => Effect.succeed(load(file)) })))
  )

const workers = workersWith((file) => specs[file])

const cli = Layer.mergeAll(repo, workers, TestConsole.layer)

const output = Effect.map(TestConsole.logLines, (lines) => lines.map(String))

describe("TestCli", () => {
  it.effect("findConfig finds the first configuration file upwards", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* TestCli.findConfig("/repo/src/deep"), Option.some("/repo/test.config.mts"))
      assert.deepStrictEqual(yield* TestCli.findConfig("/elsewhere"), Option.none())
    }).pipe(Effect.provide(fileSystem({ "/repo": ["/repo/test.config.mts", "/repo/src/deep/a.ts"] }))))

  it.effect("without a configuration file, runs every *.test.ts file below the working directory", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(TestCli.run({ cwd: "/repo" }))
      assert.isTrue(Exit.isFailure(exit))
      const lines = yield* output
      assert.strictEqual(lines[0], "✓ [default] src/math.test.ts (2 passed)")
      assert.match(lines[1], /^✗ \[default\] src\/strings\.test\.ts \(1 failed\)/)
      assert.strictEqual(lines[2], "\nTests: 2 passed, 1 failed")
    }).pipe(Effect.provide(cli)))

  it.effect("failures fail with TestsFailed, which exits with 1 without being logged again", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(TestCli.run({ cwd: "/repo" }))
      assert.instanceOf(error, TestCli.TestsFailed)
      assert.strictEqual(Runtime.getErrorExitCode(error), 1)
      assert.isFalse((error as TestCli.TestsFailed)[Runtime.errorReported])
    }).pipe(Effect.provide(cli)))

  it.effect("arguments keep the files whose path contains one of them", () =>
    Effect.gen(function*() {
      yield* TestCli.run({ cwd: "/repo", filters: ["math"] })
      assert.deepStrictEqual(yield* output, ["✓ [default] src/math.test.ts (2 passed)", "\nTests: 2 passed, 0 failed"])
    }).pipe(Effect.provide(cli)))

  it.effect("name and tags select the tests that run", () =>
    Effect.gen(function*() {
      yield* TestCli.run({ cwd: "/repo", filters: ["math"], excludeTags: ["slow"] })
      yield* TestCli.run({ cwd: "/repo", filters: ["math"], name: "divides" })
      const lines = yield* output
      assert.strictEqual(lines[0], "✓ [default] src/math.test.ts (1 passed)")
      assert.strictEqual(lines[2], "✓ [default] src/math.test.ts (1 passed)")
    }).pipe(Effect.provide(cli)))

  it.effect("list lists the tests instead of running them", () =>
    Effect.gen(function*() {
      yield* TestCli.run({ cwd: "/repo", list: true })
      assert.deepStrictEqual(yield* output, [
        "src/math.test.ts › math › adds",
        "src/math.test.ts › math › divides",
        "src/strings.test.ts › concatenates"
      ])
    }).pipe(Effect.provide(cli)))

  it.effect("wrong arguments and configurations fail with UsageError, which exits with 2", () =>
    Effect.gen(function*() {
      const unknownProject = yield* Effect.flip(TestCli.run({ cwd: "/repo", projects: ["e2e"] }))
      assert.instanceOf(unknownProject, TestCli.UsageError)
      assert.strictEqual(Runtime.getErrorExitCode(unknownProject), 2)
      assert.include(unknownProject.message, `no project named "e2e"`)
      const noFiles = yield* Effect.flip(TestCli.run({ cwd: "/repo", filters: ["nothing"] }))
      assert.include(noFiles.message, "no test files found")
      const badConfig = yield* Effect.flip(TestCli.run({ cwd: "/repo", config: "missing.config.ts" }))
      assert.include(badConfig.message, "invalid configuration /repo/missing.config.ts")
    }).pipe(Effect.provide(cli)))

  it.effect("a configuration file sets the root and the projects", () =>
    Effect.gen(function*() {
      const config = fileURLToPath(new URL("../fixtures/project/test.config.ts", import.meta.url))
      const root = config.slice(0, config.lastIndexOf("/"))
      yield* TestCli.run({ cwd: "/anywhere", config }).pipe(
        Effect.provide(fileSystem({ [root]: [`${root}/specs/math.test.ts`] })),
        Effect.provide(workersWith(() => specs["/repo/src/math.test.ts"]))
      )
      assert.deepStrictEqual(yield* output, ["✓ [math] specs/math.test.ts (2 passed)", "\nTests: 2 passed, 0 failed"])
    }).pipe(Effect.provide(TestConsole.layer)))
})
