import { assert } from "@effect/vitest"

import { Duration, Effect, FileSystem, Layer, Path, PathFilter, Schema } from "effect"

import { Test, TestAnnotation, TestConfig, TestDiscovery, TestLoader, TestRunner } from "effect/testing"

// A file system whose glob keeps the files of a fixed tree that the filter keeps
const files: Record<string, ReadonlyArray<string>> = {
  "/repo": [
    "src/a.test.ts",
    "src/a.ts",
    "src/nested/b.test.ts",
    "node_modules/dep/c.test.ts",
    "test/slow.test.ts",
    "test/slow.helpers.ts"
  ],
  "/repo/test": ["slow.test.ts", "slow.helpers.ts"]
}

const fileSystem = Layer.mergeAll(
  FileSystem.layerNoop({
    glob: (input, options) =>
      Effect.succeed(
        (files[options?.root ?? ""] ?? []).filter((file) => !PathFilter.excludes(PathFilter.fromInput(input), file))
      )
  }),
  Path.layer
)

const decode = (input: TestConfig.Input) => TestConfig.decode(input)

export default Test.register(function*() {
  yield* Test.suite("TestConfig")(function*() {
    yield* Test.test("decode validates a configuration, with durations written as strings")(function*() {
      const config = yield* decode({ projects: [{ name: "unit", files: "**/*.test.ts", timeout: "30 seconds" }] })
      assert.isTrue(Duration.equals(config.projects[0].timeout!, Duration.seconds(30)))
    })

    yield* Test.test("project names are unique")(function*() {
      const error = yield* Effect.flip(decode({
        projects: [{ name: "unit", files: "a" }, { name: "unit", files: "b" }]
      }))
      assert.include(error.message, `the project name "unit" is used more than once`)
    })

    yield* Test.test({
      label: "jobs discovers each project's files below its root, with what they need",
      local: fileSystem
    })(
      function*() {
        const config = yield* decode({
          projects: [
            { name: "unit", files: "src/**/*.test.ts" },
            {
              name: "slow",
              root: "test",
              files: ["*.ts", "!*.helpers.ts"],
              isolate: false,
              timeout: "1 minute"
            }
          ]
        })
        const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
        assert.deepStrictEqual(
          jobs.map(({ file, isolate, project }) => `${project} ${file} ${isolate}`),
          [
            "unit /repo/src/a.test.ts undefined",
            "unit /repo/src/nested/b.test.ts undefined",
            "slow /repo/test/slow.test.ts false"
          ]
        )
        assert.isTrue(Duration.equals(Duration.fromInputUnsafe(jobs[2].timeout!), Duration.minutes(1)))
      }
    )

    yield* Test.test({
      label: "a project's loader layer goes with its jobs, the configuration's by default",
      local: fileSystem
    })(function*() {
      const loaderOf = () =>
        Layer.succeed(TestLoader.Loader, {
          load: (specifier) => Effect.succeed(TestLoader.External.make({ url: specifier }))
        })
      const own = loaderOf()
      const shared = loaderOf()
      const config = yield* decode({
        loader: shared,
        projects: [{ name: "unit", files: "src/a.test.ts", loader: own }, { name: "slow", files: "test/*.ts" }]
      })
      const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
      assert.strictEqual(jobs[0].loader, own)
      assert.strictEqual(jobs[1].loader, shared)
      const error = yield* Effect.flip(TestConfig.decode({ projects: [{ name: "unit", files: "a", loader: "vite" }] }))
      assert.include(error.message, "a Layer of TestLoader.Loader")
    })

    yield* Test.test({
      label: "a project's workers layer goes with its jobs, the configuration's by default",
      local: fileSystem
    })(function*() {
      const workersOf = () => Layer.succeed(TestRunner.Workers, { capacity: 1, spawn: () => Effect.never })
      const own = workersOf()
      const shared = workersOf()
      const config = yield* decode({
        workers: shared,
        projects: [{ name: "unit", files: "src/a.test.ts", workers: own }, { name: "slow", files: "test/*.ts" }]
      })
      const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
      assert.strictEqual(jobs[0].workers, own)
      assert.strictEqual(jobs[1].workers, shared)
      const error = yield* Effect.flip(
        TestConfig.decode({ projects: [{ name: "unit", files: "a", workers: "threads" }] })
      )
      assert.include(error.message, "a Layer of TestRunner.Workers")
    })

    yield* Test.test({ label: "files is any PathFilter input, and selects only what it says", local: fileSystem })(
      function*() {
        const discover = (files: PathFilter.Input) =>
          Effect.flatMap(
            decode({ projects: [{ name: "all", files }] }),
            (config) => Effect.map(TestConfig.jobs(config, { root: "/repo" }), (jobs) => jobs.map((job) => job.id))
          )
        assert.deepStrictEqual(yield* discover("**/*.test.ts"), [
          "/repo/src/a.test.ts",
          "/repo/src/nested/b.test.ts",
          "/repo/node_modules/dep/c.test.ts",
          "/repo/test/slow.test.ts"
        ])
        assert.deepStrictEqual(yield* discover(PathFilter.restrict("**/*.test.ts", TestConfig.ignored)), [
          "/repo/src/a.test.ts",
          "/repo/src/nested/b.test.ts",
          "/repo/test/slow.test.ts"
        ])
        const error = yield* Effect.flip(TestConfig.decode({ projects: [{ name: "all", files: 1 }] }))
        assert.include(error.message, "a PathFilter input")
      }
    )

    yield* Test.test({ label: "discover lists what a project runs below its root, files or not", local: fileSystem })(
      function*() {
        const roots: Array<string> = []
        const operations = TestDiscovery.make((root) =>
          Effect.sync(() => {
            roots.push(root)
            return [{ id: "api:getPet", file: `${root}/petstore.yaml` }, { id: "api:addPet" }]
          })
        )
        const config = yield* decode({ projects: [{ name: "api", root: "specs", discover: operations }] })
        const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
        assert.deepStrictEqual(roots, ["/repo/specs"])
        assert.deepStrictEqual(jobs.map(({ file, id, project }) => ({ id, file, project })), [
          { id: "api:getPet", file: "/repo/specs/petstore.yaml", project: "api" },
          { id: "api:addPet", file: undefined, project: "api" }
        ])
        const failing = yield* decode({
          projects: [{ name: "api", discover: TestDiscovery.make(() => Effect.fail("unreachable")) }]
        })
        const error = yield* Effect.flip(TestConfig.jobs(failing, { root: "/repo" }))
        assert.instanceOf(error, TestDiscovery.DiscoveryError)
        assert.strictEqual(error.cause, "unreachable")
      }
    )

    yield* Test.test("a project has either files or discover")(function*() {
      for (
        const project of [{ name: "none" }, { name: "both", files: "*.ts", discover: TestDiscovery.files("*.ts") }]
      ) {
        const error = yield* Effect.flip(TestConfig.decode({ projects: [project] }))
        assert.include(error.message, `the project "${project.name}" needs either files or discover`)
      }
    })

    yield* Test.test("annotations are the TestAnnotations reporters show")(function*() {
      const issue = TestAnnotation.make("acme/Issue", { schema: Schema.String, initial: "", combine: (_, b) => b })
      const config = yield* TestConfig.decode({ projects: [{ name: "unit", files: "*.ts" }], annotations: [issue] })
      assert.deepStrictEqual(config.annotations, [issue])
      const error = yield* Effect.flip(
        TestConfig.decode({ projects: [{ name: "unit", files: "*.ts" }], annotations: [{ id: "acme/Issue" }] })
      )
      assert.include(error.message, "Expected a TestAnnotation")
    })

    yield* Test.test({
      label: "failOnNoTests applies to the files of every project that does not set it",
      local: fileSystem
    })(
      function*() {
        const config = yield* decode({
          projects: [
            { name: "unit", files: "src/**/*.test.ts" },
            { name: "slow", root: "test", files: "*.test.ts", run: { failOnNoTests: true } }
          ],
          failOnNoTests: false
        })
        const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
        assert.deepStrictEqual(jobs.map((job) => job.run?.failOnNoTests), [false, false, true])
      }
    )

    yield* Test.test({
      label: "settings apply to the tests of every project, beneath each project's own",
      local: fileSystem
    })(
      function*() {
        const config = yield* decode({
          projects: [
            { name: "unit", files: "src/**/*.test.ts" },
            { name: "slow", root: "test", files: "*.test.ts", settings: { timeout: "1 minute" } }
          ],
          settings: { timeout: "5 seconds", runs: 200 }
        })
        const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
        assert.deepStrictEqual(jobs.map((job) => job.run?.settings), [
          { timeout: Duration.seconds(5), runs: 200 },
          { timeout: Duration.seconds(5), runs: 200 },
          { timeout: Duration.minutes(1), runs: 200 }
        ])
      }
    )

    yield* Test.test({
      label: "env settings apply to every project, beneath each project's own variables",
      local: fileSystem
    })(function*() {
      const config = yield* decode({
        projects: [
          { name: "unit", files: "src/**/*.test.ts" },
          { name: "slow", root: "test", files: "*.test.ts", settings: { env: { REGION: "us" }, runs: 5 } }
        ],
        settings: { env: { REGION: "eu", CURRENCY: "EUR" }, runs: 200 }
      })
      const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
      assert.deepStrictEqual(jobs.map((job) => job.run?.settings?.runs), [200, 200, 5])
      // variable by variable, unlike other settings
      assert.deepStrictEqual(jobs.map((job) => job.run?.settings?.env), [
        { REGION: "eu", CURRENCY: "EUR" },
        { REGION: "eu", CURRENCY: "EUR" },
        { REGION: "us", CURRENCY: "EUR" }
      ])
    })

    yield* Test.test({ label: "a file selected by two projects is an error", local: fileSystem })(function*() {
      const config = yield* decode({
        projects: [{ name: "unit", files: "src/**/*.test.ts" }, { name: "all", files: "**/*.test.ts" }]
      })
      const error = yield* Effect.flip(TestConfig.jobs(config, { root: "/repo" }))
      assert.instanceOf(error, TestConfig.ProjectOverlapError)
      assert.deepStrictEqual(error.projects, ["unit", "all"])
      assert.strictEqual(error.id, "/repo/src/a.test.ts")
    })
  })
})
