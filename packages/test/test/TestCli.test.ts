import { TestCli } from "@effect/test"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, FileSystem, Layer, Option, Path, PathFilter, Runtime, Stream } from "effect"
import { RpcSerialization } from "effect/rpc"
import { Test, TestConsole, TestEvent, TestExecutor, TestRpc, TestRunner } from "effect/testing"
import { fileURLToPath } from "node:url"
import { issue } from "../fixtures/annotated/annotations.ts"

const specs: Record<string, { readonly [name: string]: Test.Spec<never> }> = {
  "/repo/src/math.test.ts": {
    math: Test.suite("math", [
      Test.test("adds", Effect.void),
      Test.test("divides", Effect.void).pipe(Test.tag("slow"))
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

// Workers, one at a time, that run the specs `load` gives for a file
const workersWith = (load: (file: string) => { readonly [name: string]: Test.Spec<never> }) =>
  Layer.succeed(TestRunner.Workers, {
    capacity: 1,
    spawn: () =>
      Effect.succeed(TestRpc.Client.of({
        codecFor: RpcSerialization.json.codecFor,
        Run: ({ module, options }) =>
          Stream.mapEffect(
            TestExecutor.stream(load(module.url), options),
            (event) => Effect.orDie(TestEvent.serializeEvent(event, RpcSerialization.json.codecFor))
          )
      }))
  })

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

  it.effect("the reporter shows the annotations of the configuration", () =>
    Effect.gen(function*() {
      const config = fileURLToPath(new URL("../fixtures/annotated/test.config.ts", import.meta.url))
      const root = config.slice(0, config.lastIndexOf("/"))
      yield* Effect.exit(
        TestCli.run({ cwd: "/anywhere", config }).pipe(
          Effect.provide(fileSystem({ [root]: [`${root}/specs/refunds.test.ts`] })),
          Effect.provide(workersWith(() => ({
            refunds: Test.test("refunds", Effect.fail("nope")).pipe(Test.annotate(issue, "#123"))
          })))
        )
      )
      const [file] = yield* output
      assert.match(file, /^✗ \[payments\] specs\/refunds\.test\.ts \(1 failed\)\n {2}✗ refunds {2}\(issue #123\)\n/)
    }).pipe(Effect.provide(TestConsole.layer)))
})
