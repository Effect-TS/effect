import { assert } from "@effect/vitest"
import { Duration, Effect, FileSystem, Layer, Path, PathFilter, Schema } from "effect"
import { Test, TestAnnotation, TestConfig, TestDiscovery, TestLoader, TestRunner } from "effect/testing"

const makeMemoryFileSystem = (files: ReadonlyArray<string>): Layer.Layer<FileSystem.FileSystem> =>
  FileSystem.layerNoop({
    glob: (input, options) =>
      Effect.sync(() => {
        const root = (options?.root ?? "/").replace(/\/+$/, "")
        const prefix = root === "" ? "/" : `${root}/`
        const filter = PathFilter.fromInput(input)
        const matches: Array<string> = []
        for (const file of files) {
          if (!file.startsWith(prefix)) continue
          const relative = file.slice(prefix.length)
          if (!PathFilter.excludes(filter, relative)) matches.push(relative)
        }
        return matches.sort()
      })
  })

const repoFiles = [
  "/repo/src/math.test.ts",
  "/repo/src/slow/db.test.ts",
  "/repo/src/fixtures/helper.test.ts",
  "/repo/src/skip.skip.test.ts",
  "/repo/packages/web/app.test.ts",
  "/repo/packages/web/util.spec.ts",
  "/repo/node_modules/pkg/dep.test.ts",
  "/repo/packages/web/node_modules/other/x.test.ts",
  "/repo/.git/hooks/pre.test.ts",
  "/repo/packages/web/.git/config.test.ts",
  "/repo/README.md"
] as const

const memoryEnv = Layer.mergeAll(makeMemoryFileSystem(repoFiles), Path.layer)

const dummyLoaderA: Layer.Layer<TestLoader.Loader> = Layer.succeed(TestLoader.Loader, TestLoader.native)
const dummyLoaderB: Layer.Layer<TestLoader.Loader> = Layer.succeed(TestLoader.Loader, TestLoader.native)

const makeDummyWorkers = (): Layer.Layer<TestRunner.Workers> =>
  Layer.succeed(
    TestRunner.Workers,
    TestRunner.Workers.of({
      capacity: 1,
      spawn: () => Effect.die("not used in config tests")
    })
  )

const dummyWorkersA = makeDummyWorkers()
const dummyWorkersB = makeDummyWorkers()

const queriesAnnotation = TestAnnotation.make<number>("test/Queries", {
  schema: Schema.Number,
  initial: 0,
  combine: (a, b) => a + b,
  render: (count) => count === 0 ? undefined : `${count} queries`
})

const regionAnnotation = TestAnnotation.make<string>("test/Region", {
  schema: Schema.String,
  initial: "",
  combine: (_a, b) => b,
  render: (region) => region.length === 0 ? undefined : `region ${region}`
})

export default Test.root("Configuration and discovery")(function*() {
  yield* Test.suite("decode and validation")(function*() {
    yield* Test.test("decodes a valid configuration with string durations")(function*() {
      const input = TestConfig.make({
        projects: [
          {
            name: "unit",
            root: "src",
            files: "**/*.test.ts",
            workers: dummyWorkersA,
            loader: dummyLoaderA,
            isolate: false,
            timeout: "30 seconds",
            run: { concurrency: 4, failOnNoTests: true },
            settings: {
              timeout: "5 seconds",
              retries: 2,
              repeats: 3,
              runs: 50,
              shrinks: 20,
              size: 8,
              seed: 42,
              env: { MODE: "test", DROP: null }
            }
          }
        ],
        workers: dummyWorkersB,
        loader: dummyLoaderB,
        maxWorkers: "unbounded",
        bail: 3,
        failOnNoTests: false,
        settings: { timeout: "10 seconds" },
        annotations: [queriesAnnotation]
      })

      const config = yield* TestConfig.decode(input)
      assert.strictEqual(config.projects.length, 1)
      assert.strictEqual(config.projects[0].name, "unit")
      assert.strictEqual(config.projects[0].root, "src")
      assert.strictEqual(config.projects[0].isolate, false)
      assert.isTrue(Duration.equals(config.projects[0].timeout!, Duration.seconds(30)))
      assert.isTrue(Duration.equals(config.projects[0].settings!.timeout!, Duration.seconds(5)))
      assert.strictEqual(config.projects[0].settings!.retries, 2)
      assert.strictEqual(config.projects[0].settings!.repeats, 3)
      assert.deepStrictEqual(config.projects[0].settings!.env, { MODE: "test", DROP: null })
      assert.strictEqual(config.maxWorkers, "unbounded")
      assert.strictEqual(config.bail, 3)
      assert.strictEqual(config.failOnNoTests, false)
      assert.isTrue(Duration.equals(config.settings!.timeout!, Duration.seconds(10)))
      assert.deepStrictEqual(config.annotations, [queriesAnnotation])
    })

    const invalidCases: ReadonlyArray<readonly [string, unknown]> = [
      ["missing projects", {}],
      ["invalid project timeout duration", { projects: [{ name: "a", files: "*.ts", timeout: "forever" }] }],
      [
        "invalid settings timeout duration",
        { projects: [{ name: "a", files: "*.ts" }], settings: { timeout: "not-a-duration" } }
      ],
      ["invalid maxWorkers string", { projects: [{ name: "a", files: "*.ts" }], maxWorkers: "many" }],
      ["invalid files input", { projects: [{ name: "a", files: 123 }] }],
      ["invalid files list element", { projects: [{ name: "a", files: ["**/*.ts", 42] }] }],
      ["invalid discover value", { projects: [{ name: "a", discover: { discover: () => [] } }] }],
      ["invalid loader layer", { projects: [{ name: "a", files: "*.ts" }], loader: "not-a-layer" }],
      ["invalid workers layer", { projects: [{ name: "a", files: "*.ts" }], workers: "not-a-layer" }],
      ["invalid annotation entry", { projects: [{ name: "a", files: "*.ts" }], annotations: ["not-an-annotation"] }],
      [
        "duplicate project names",
        {
          projects: [
            { name: "unit", files: "a/*.ts" },
            { name: "unit", files: "b/*.ts" }
          ]
        }
      ]
    ]

    for (const [label, input] of invalidCases) {
      yield* Test.test(`rejects ${label}`)(function*() {
        const error = yield* Effect.flip(TestConfig.decode(input))
        assert.strictEqual(error._tag, "SchemaError")
      })
    }

    yield* Test.test("project names must be unique and error names the duplicate")(function*() {
      const error = yield* Effect.flip(
        TestConfig.decode({
          projects: [
            { name: "api", files: "a/*.ts" },
            { name: "web", files: "b/*.ts" },
            { name: "api", files: "c/*.ts" }
          ]
        })
      )
      assert.strictEqual(error._tag, "SchemaError")
      assert.include(error.message, "api")
    })

    const sourceCases: ReadonlyArray<readonly [string, Record<string, unknown>, boolean]> = [
      ["only files", { name: "p", files: "**/*.test.ts" }, true],
      ["only discover", { name: "p", discover: TestDiscovery.make(() => Effect.succeed([])) }, true],
      ["neither files nor discover", { name: "p" }, false],
      [
        "both files and discover",
        { name: "p", files: "**/*.test.ts", discover: TestDiscovery.make(() => Effect.succeed([])) },
        false
      ]
    ]

    for (const [label, project, valid] of sourceCases) {
      yield* Test.test(`a project with ${label} is ${valid ? "accepted" : "rejected"}`)(function*() {
        const result = yield* Effect.exit(TestConfig.decode({ projects: [project] }))
        assert.strictEqual(result._tag === "Success", valid)
      })
    }

    yield* Test.test("preserves custom annotations for reporters to render")(function*() {
      const config = yield* TestConfig.decode(
        TestConfig.make({
          projects: [{ name: "unit", files: "**/*.test.ts" }],
          annotations: [queriesAnnotation, regionAnnotation]
        })
      )
      assert.deepStrictEqual(config.annotations, [queriesAnnotation, regionAnnotation])

      const map = TestAnnotation.add(
        TestAnnotation.add(TestAnnotation.empty, queriesAnnotation, 4),
        regionAnnotation,
        "eu-west"
      )
      const encoded = yield* TestAnnotation.serialize(map, Schema.toCodecJson)
      const rendered = yield* TestAnnotation.render(encoded, config.annotations!, Schema.toCodecJson)
      assert.deepStrictEqual(rendered, ["4 queries", "region eu-west"])
    })
  })

  yield* Test.suite({ label: "jobs and defaults", layer: memoryEnv })(function*() {
    yield* Test.test("discovers each project's files below its root with project, run options, timeout and isolation")(
      function*() {
        const config = yield* TestConfig.decode(
          TestConfig.make({
            projects: [
              {
                name: "core",
                root: "src",
                files: ["*.test.ts"],
                timeout: "15 seconds",
                isolate: false,
                run: { concurrency: 2, bail: 1 }
              },
              {
                name: "web",
                root: "packages/web",
                files: "*.test.ts",
                timeout: "1 minute"
              }
            ]
          })
        )

        const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
        assert.deepStrictEqual(
          jobs.map((job) => ({
            id: job.id,
            file: job.file,
            project: job.project,
            isolate: job.isolate,
            timeout: job.timeout,
            run: job.run
          })),
          [
            {
              id: "/repo/src/math.test.ts",
              file: "/repo/src/math.test.ts",
              project: "core",
              isolate: false,
              timeout: Duration.seconds(15),
              run: { concurrency: 2, bail: 1 }
            },
            {
              id: "/repo/src/skip.skip.test.ts",
              file: "/repo/src/skip.skip.test.ts",
              project: "core",
              isolate: false,
              timeout: Duration.seconds(15),
              run: { concurrency: 2, bail: 1 }
            },
            {
              id: "/repo/packages/web/app.test.ts",
              file: "/repo/packages/web/app.test.ts",
              project: "web",
              isolate: undefined,
              timeout: Duration.minutes(1),
              run: undefined
            }
          ]
        )
      }
    )

    yield* Test.test("a project's loader layer goes with its jobs, the configuration's by default")(function*() {
      const config = yield* TestConfig.decode(
        TestConfig.make({
          loader: dummyLoaderA,
          projects: [
            { name: "default-loader", root: "src", files: "math.test.ts" },
            { name: "custom-loader", root: "packages/web", files: "app.test.ts", loader: dummyLoaderB }
          ]
        })
      )

      const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
      assert.strictEqual(jobs[0].loader, dummyLoaderA)
      assert.strictEqual(jobs[1].loader, dummyLoaderB)
    })

    yield* Test.test("a project's workers layer goes with its jobs, the configuration's by default")(function*() {
      const config = yield* TestConfig.decode(
        TestConfig.make({
          workers: dummyWorkersA,
          projects: [
            { name: "default-workers", root: "src", files: "math.test.ts" },
            { name: "custom-workers", root: "packages/web", files: "app.test.ts", workers: dummyWorkersB }
          ]
        })
      )

      const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
      assert.strictEqual(jobs[0].workers, dummyWorkersA)
      assert.strictEqual(jobs[1].workers, dummyWorkersB)
    })

    yield* Test.test("failOnNoTests applies to every project that does not set it")(function*() {
      const config = yield* TestConfig.decode(
        TestConfig.make({
          failOnNoTests: false,
          projects: [
            { name: "inherits", root: "src", files: "math.test.ts" },
            { name: "overrides", root: "packages/web", files: "app.test.ts", run: { failOnNoTests: true } }
          ]
        })
      )

      const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
      assert.strictEqual(jobs[0].run?.failOnNoTests, false)
      assert.strictEqual(jobs[1].run?.failOnNoTests, true)
    })

    yield* Test.test("configuration settings apply beneath each project's own, merging env per variable")(function*() {
      const config = yield* TestConfig.decode(
        TestConfig.make({
          settings: {
            timeout: "10 seconds",
            retries: 2,
            repeats: 3,
            env: { SHARED: "config", OVERRIDE: "config", UNSET: "config" }
          },
          projects: [
            { name: "inherits", root: "src", files: "math.test.ts" },
            {
              name: "overrides",
              root: "packages/web",
              files: "app.test.ts",
              settings: {
                retries: 5,
                env: { OVERRIDE: "project", UNSET: null, EXTRA: "project" }
              }
            }
          ]
        })
      )

      const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
      assert.isTrue(Duration.equals(jobs[0].run!.settings!.timeout!, Duration.seconds(10)))
      assert.strictEqual(jobs[0].run!.settings!.retries, 2)
      assert.strictEqual(jobs[0].run!.settings!.repeats, 3)
      assert.deepStrictEqual(jobs[0].run!.settings!.env, {
        SHARED: "config",
        OVERRIDE: "config",
        UNSET: "config"
      })

      assert.isTrue(Duration.equals(jobs[1].run!.settings!.timeout!, Duration.seconds(10)))
      assert.strictEqual(jobs[1].run!.settings!.retries, 5)
      assert.strictEqual(jobs[1].run!.settings!.repeats, 3)
      assert.deepStrictEqual(jobs[1].run!.settings!.env, {
        SHARED: "config",
        OVERRIDE: "project",
        UNSET: null,
        EXTRA: "project"
      })
    })

    yield* Test.test("a file selected by two projects fails with ProjectOverlapError")(function*() {
      const config = yield* TestConfig.decode(
        TestConfig.make({
          projects: [
            { name: "first", root: "src", files: "**/*.test.ts" },
            { name: "second", root: "src/slow", files: "*.test.ts" }
          ]
        })
      )

      const error = yield* Effect.flip(TestConfig.jobs(config, { root: "/repo" }))
      assert.strictEqual(error._tag, "ProjectOverlapError")
      if (error._tag === "ProjectOverlapError") {
        assert.strictEqual(error.id, "/repo/src/slow/db.test.ts")
        assert.deepStrictEqual(error.projects, ["first", "second"])
        assert.include(error.message, "first and second")
      }
    })
  })

  yield* Test.suite({ label: "files filter and ignored", layer: memoryEnv })(function*() {
    const filterCases: ReadonlyArray<readonly [string, PathFilter.Input, ReadonlyArray<string>]> = [
      [
        "a single glob string",
        "src/*.test.ts",
        ["/repo/src/math.test.ts", "/repo/src/skip.skip.test.ts"]
      ],
      [
        "a list of include and exclude strings",
        ["src/**/*.test.ts", "!src/fixtures/**", "!src/slow/**"],
        ["/repo/src/math.test.ts", "/repo/src/skip.skip.test.ts"]
      ],
      [
        "a list mixing patterns and PathFilter rules",
        ["src/**/*.test.ts", PathFilter.exclude("src/fixtures"), PathFilter.exclude("**/*.skip.test.ts")],
        ["/repo/src/math.test.ts", "/repo/src/slow/db.test.ts"]
      ],
      [
        "a PathFilter.select filter",
        PathFilter.select(["packages/web/*.spec.ts", "src/math.test.ts"]),
        ["/repo/packages/web/util.spec.ts", "/repo/src/math.test.ts"]
      ],
      [
        "a PathFilter.restrict with TestConfig.ignored",
        PathFilter.restrict("**/*.test.ts", TestConfig.ignored),
        [
          "/repo/packages/web/app.test.ts",
          "/repo/src/fixtures/helper.test.ts",
          "/repo/src/math.test.ts",
          "/repo/src/skip.skip.test.ts",
          "/repo/src/slow/db.test.ts"
        ]
      ]
    ]

    for (const [label, files, expected] of filterCases) {
      yield* Test.test(`files selects only what ${label} matches`)(function*() {
        const config = yield* TestConfig.decode(TestConfig.make({ projects: [{ name: "p", files }] }))
        const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
        assert.deepStrictEqual(jobs.map((job) => job.id), expected)
      })
    }

    yield* Test.test("TestConfig.ignored leaves out node_modules and .git at any depth")(function*() {
      assert.isTrue(PathFilter.excludes(TestConfig.ignored, "node_modules/a/b.test.ts"))
      assert.isTrue(PathFilter.excludes(TestConfig.ignored, "packages/x/node_modules/a/b.test.ts"))
      assert.isTrue(PathFilter.excludes(TestConfig.ignored, ".git/hooks/a.test.ts"))
      assert.isTrue(PathFilter.excludes(TestConfig.ignored, "packages/x/.git/a.test.ts"))
      assert.isFalse(PathFilter.excludes(TestConfig.ignored, "src/math.test.ts"))
      assert.isFalse(PathFilter.excludes(TestConfig.ignored, "packages/web/app.test.ts"))
    })
  })

  yield* Test.suite("TestDiscovery")(function*() {
    yield* Test.test({
      label: "discover lists what a project runs below its root, files or not",
      layer: memoryEnv
    })(function*() {
      const seenRoots: Array<string> = []
      const custom = TestDiscovery.make((root) =>
        Effect.sync(() => {
          seenRoots.push(root)
          return [
            { id: `virtual:${root}/suite-a` },
            { id: `${root}/guide.md#0`, file: `${root}/guide.md` }
          ]
        })
      )
      assert.isTrue(TestDiscovery.isDiscovery(custom))
      assert.isFalse(TestDiscovery.isDiscovery({}))

      const config = yield* TestConfig.decode(
        TestConfig.make({
          projects: [{ name: "docs", root: "docs", discover: custom }]
        })
      )
      const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
      assert.deepStrictEqual(seenRoots, ["/repo/docs"])
      assert.deepStrictEqual(
        jobs.map(({ file, id, project }) => ({ id, file, project })),
        [
          { id: "virtual:/repo/docs/suite-a", file: undefined, project: "docs" },
          { id: "/repo/docs/guide.md#0", file: "/repo/docs/guide.md", project: "docs" }
        ]
      )
    })

    yield* Test.test({
      label: "TestDiscovery.files lists files with their absolute path as id and file",
      layer: memoryEnv
    })(function*() {
      const entries = yield* TestDiscovery.files("*.test.ts").discover("/repo/src")
      assert.deepStrictEqual(entries, [
        { id: "/repo/src/math.test.ts", file: "/repo/src/math.test.ts" },
        { id: "/repo/src/skip.skip.test.ts", file: "/repo/src/skip.skip.test.ts" }
      ])
    })

    yield* Test.test({
      label: "TestDiscovery.make wraps any failure as a DiscoveryError of its root",
      layer: memoryEnv
    })(function*() {
      const failing = TestDiscovery.make(() => Effect.fail("unreadable directory"))
      const error = yield* Effect.flip(failing.discover("/repo/broken"))
      assert.strictEqual(error._tag, "DiscoveryError")
      assert.strictEqual(error.root, "/repo/broken")
      assert.include(error.message, "/repo/broken")
    })

    yield* Test.test({
      label: "TestDiscovery.files reports a FileSystem glob failure as a DiscoveryError",
      layer: Layer.mergeAll(FileSystem.layerNoop({}), Path.layer)
    })(function*() {
      const error = yield* Effect.flip(TestDiscovery.files("**/*.test.ts").discover("/repo/missing"))
      assert.strictEqual(error._tag, "DiscoveryError")
      assert.strictEqual(error.root, "/repo/missing")
    })
  })
})
