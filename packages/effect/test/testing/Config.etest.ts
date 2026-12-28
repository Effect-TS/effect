import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Duration, Effect, FileSystem, Layer, Option, Path, PathFilter, Schema } from "effect"
import { Assert, Test, TestAnnotation, TestSnapshot } from "effect/testing"
import { TestConfig, TestDiscovery, TestLoader, TestRunner } from "effect/testing/runner"
import { fileURLToPath } from "node:url"
import validConfig from "./fixtures/config/valid.config.ts"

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
  "/repo/packages/web/__snapshots__/app.test.ts",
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
      Assert.strictEquals(config.projects.length, 1)
      Assert.strictEquals(config.projects[0].name, "unit")
      Assert.strictEquals(config.projects[0].root, "src")
      Assert.isFalse(config.projects[0].isolate)
      Assert.equals(config.projects[0].timeout, Duration.seconds(30))
      Assert.equals(config.projects[0].settings?.timeout, Duration.seconds(5))
      Assert.strictEquals(config.projects[0].settings?.retries, 2)
      Assert.strictEquals(config.projects[0].settings?.repeats, 3)
      Assert.equals(config.projects[0].settings?.env, { MODE: "test", DROP: null })
      Assert.strictEquals(config.maxWorkers, "unbounded")
      Assert.strictEquals(config.bail, 3)
      Assert.isFalse(config.failOnNoTests)
      Assert.equals(config.settings?.timeout, Duration.seconds(10))
      Assert.equals(config.annotations, [queriesAnnotation])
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
      ["invalid snapshots string", { projects: [{ name: "a", files: "*.ts" }], snapshots: "yes" }],
      ["invalid snapshots layer", { projects: [{ name: "a", files: "*.ts" }], snapshots: Layer.empty }],
      [
        "invalid snapshots options field",
        { projects: [{ name: "a", files: "*.ts" }], snapshots: { path: "not-a-function" } }
      ],
      [
        "invalid snapshots unknown key",
        { projects: [{ name: "a", files: "*.ts" }], snapshots: { extra: () => "" } }
      ],
      [
        "invalid project snapshots",
        { projects: [{ name: "a", files: "*.ts", snapshots: 123 }] }
      ],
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
        Assert.hasTag(error, "SchemaError")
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
      Assert.hasTag(error, "SchemaError")
      Assert.includes(error.message, "api")
    })

    const sourceCases: ReadonlyArray<readonly [string, Record<string, unknown>, boolean]> = [
      ["only files", { name: "p", files: "**/*.test.ts" }, true],
      ["a partial rule", { name: "p", files: [{ _tag: "Include", matcher: null }] }, false],
      ["a malformed matcher", { name: "p", files: [{ ...PathFilter.include("x"), matcher: { match: 1 } }] }, false],
      ["an invalid scope", { name: "p", files: [{ ...PathFilter.exclude("x"), scope: [1] }] }, false],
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
        Assert.strictEquals(result._tag === "Success", valid)
      })
    }

    yield* Test.test("preserves custom annotations for reporters to render")(function*() {
      const config = yield* TestConfig.decode(
        TestConfig.make({
          projects: [{ name: "unit", files: "**/*.test.ts" }],
          annotations: [queriesAnnotation, regionAnnotation]
        })
      )
      Assert.equals(config.annotations, [queriesAnnotation, regionAnnotation])

      const map = TestAnnotation.add(
        TestAnnotation.add(TestAnnotation.empty, queriesAnnotation, 4),
        regionAnnotation,
        "eu-west"
      )
      const encoded = yield* TestAnnotation.serialize(map, Schema.toCodecJson)
      const rendered = yield* TestAnnotation.render(encoded, config.annotations!, Schema.toCodecJson)
      Assert.equals(rendered, ["4 queries", "region eu-west"])
    })
  })

  yield* Test.suite({ label: "jobs and defaults", layer: memoryEnv })(function*() {
    yield* Test.test(
      "discovers each project's files below its root, with their path from the root of the configuration, project, " +
        "run options, timeout and isolation"
    )(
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
        Assert.equals(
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
              file: "src/math.test.ts",
              project: "core",
              isolate: false,
              timeout: Duration.seconds(15),
              run: { concurrency: 2, bail: 1 }
            },
            {
              id: "/repo/src/skip.skip.test.ts",
              file: "src/skip.skip.test.ts",
              project: "core",
              isolate: false,
              timeout: Duration.seconds(15),
              run: { concurrency: 2, bail: 1 }
            },
            {
              id: "/repo/packages/web/app.test.ts",
              file: "packages/web/app.test.ts",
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
      Assert.strictEquals(jobs[0].loader, dummyLoaderA)
      Assert.strictEquals(jobs[1].loader, dummyLoaderB)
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
      Assert.strictEquals(jobs[0].workers, dummyWorkersA)
      Assert.strictEquals(jobs[1].workers, dummyWorkersB)
    })

    yield* Test.test("can discover only the selected projects")(function*() {
      const config = yield* TestConfig.decode(
        TestConfig.make({
          projects: [
            { name: "core", root: "src", files: "math.test.ts" },
            { name: "web", root: "packages/web", files: "app.test.ts" }
          ]
        })
      )

      const jobs = yield* TestConfig.jobs(config, { root: "/repo", projects: ["web"] })
      Assert.equals(jobs.map((job) => job.project), ["web"])
      Assert.equals(jobs.map((job) => job.file), ["packages/web/app.test.ts"])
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
      Assert.isFalse(jobs[0].run?.failOnNoTests)
      Assert.isTrue(jobs[1].run?.failOnNoTests)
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
      Assert.equals(jobs[0].run?.settings?.timeout, Duration.seconds(10))
      Assert.strictEquals(jobs[0].run?.settings?.retries, 2)
      Assert.strictEquals(jobs[0].run?.settings?.repeats, 3)
      Assert.equals(jobs[0].run?.settings?.env, {
        SHARED: "config",
        OVERRIDE: "config",
        UNSET: "config"
      })

      Assert.equals(jobs[1].run?.settings?.timeout, Duration.seconds(10))
      Assert.strictEquals(jobs[1].run?.settings?.retries, 5)
      Assert.strictEquals(jobs[1].run?.settings?.repeats, 3)
      Assert.equals(jobs[1].run?.settings?.env, {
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
      Assert.hasTag(error, "ProjectOverlapError")
      Assert.strictEquals(error.id, "/repo/src/slow/db.test.ts")
      Assert.equals(error.projects, ["first", "second"])
      Assert.includes(error.message, "first and second")
    })
  })

  yield* Test.suite({ label: "files filter and ignored", layer: memoryEnv })(function*() {
    yield* Test.test("one-shot filters survive validation, repeated discovery and cached imports")(function*() {
      const url = fileURLToPath(new URL("./fixtures/config/iterator.config.ts", import.meta.url))
      const direct = TestConfig.make({ projects: [{ name: "p", files: ["src/math.test.ts"].values() }] })
      for (let index = 0; index < 2; index++) {
        const loaded = yield* TestConfig.load(url)
        Assert.strictEquals(loaded.projects[0].timeout, "1 second")
        for (const input of [direct, loaded]) {
          const config = yield* TestConfig.decode(input)
          const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
          Assert.equals(jobs.map((job) => job.file), ["src/math.test.ts"])
        }
      }
    })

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
        Assert.equals(jobs.map((job) => job.id), expected)
      })
    }

    yield* Test.test("TestConfig.ignored leaves out node_modules, .git, and __snapshots__ at any depth")(function*() {
      Assert.isTrue(PathFilter.excludes(TestConfig.ignored, "node_modules/a/b.test.ts"))
      Assert.isTrue(PathFilter.excludes(TestConfig.ignored, "packages/x/node_modules/a/b.test.ts"))
      Assert.isTrue(PathFilter.excludes(TestConfig.ignored, ".git/hooks/a.test.ts"))
      Assert.isTrue(PathFilter.excludes(TestConfig.ignored, "packages/x/.git/a.test.ts"))
      Assert.isTrue(PathFilter.excludes(TestConfig.ignored, "__snapshots__/math.test.ts.snap"))
      Assert.isTrue(PathFilter.excludes(TestConfig.ignored, "packages/x/__snapshots__/a.test.ts"))
      Assert.isFalse(PathFilter.excludes(TestConfig.ignored, "src/math.test.ts"))
      Assert.isFalse(PathFilter.excludes(TestConfig.ignored, "packages/web/app.test.ts"))
    })
  })

  yield* Test.suite({ label: "snapshots configuration", layer: Layer.merge(NodeFileSystem.layer, NodePath.layer) })(
    function*() {
      yield* Test.test("jobs attaches file-backed snapshots by default and respects project overrides")(function*() {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* Effect.scoped(Effect.gen(function*() {
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-test-config-snaps-" })
          yield* fs.makeDirectory(path.join(dir, "a"), { recursive: true })
          yield* fs.makeDirectory(path.join(dir, "b"), { recursive: true })
          yield* fs.makeDirectory(path.join(dir, "c"), { recursive: true })
          yield* fs.writeFileString(path.join(dir, "a", "one.test.ts"), "")
          yield* fs.writeFileString(path.join(dir, "b", "two.test.ts"), "")
          yield* fs.writeFileString(path.join(dir, "c", "three.test.ts"), "")

          const customFiles: Array<string> = []
          const memoryStore = TestSnapshot.makeMemory({ existing: "from-memory" })

          const config = yield* TestConfig.decode(
            TestConfig.make({
              projects: [
                { name: "default-fs", root: "a", files: "*.test.ts" },
                { name: "disabled", root: "b", files: "*.test.ts", snapshots: false },
                {
                  name: "custom-fn",
                  root: "c",
                  files: "*.test.ts",
                  snapshots: (file) => {
                    customFiles.push(file)
                    return Layer.succeed(TestSnapshot.Store, memoryStore)
                  }
                }
              ]
            })
          )

          const jobs = yield* TestConfig.jobs(config, { root: dir })
          Assert.strictEquals(jobs.length, 3)

          // default-fs writes to <dir>/a/__snapshots__/one.test.ts.snap
          const fsLayer = Assert.present(jobs[0].snapshots)
          yield* Effect.flatMap(TestSnapshot.Store, (store) => store.set("k", "v")).pipe(Effect.provide(fsLayer))
          const snapPath = path.join(dir, "a", "__snapshots__", "one.test.ts.snap")
          Assert.isTrue(yield* fs.exists(snapPath))
          Assert.includes(yield* fs.readFileString(snapPath), "v")

          // disabled attaches no store
          Assert.isUndefined(jobs[1].snapshots)

          // custom-fn receives absolute file path and uses returned layer
          Assert.equals(customFiles, [path.join(dir, "c", "three.test.ts")])
          const customLayer = Assert.present(jobs[2].snapshots)
          const got = yield* Effect.flatMap(TestSnapshot.Store, (store) => store.get("existing")).pipe(
            Effect.provide(customLayer)
          )
          Assert.some(got, "from-memory")
        }))
      })

      yield* Test.test("supports FileSystemOptions and project overriding config snapshots")(function*() {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* Effect.scoped(Effect.gen(function*() {
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-test-config-snaps-opts-" })
          yield* fs.makeDirectory(path.join(dir, "p1"), { recursive: true })
          yield* fs.makeDirectory(path.join(dir, "p2"), { recursive: true })
          yield* fs.writeFileString(path.join(dir, "p1", "a.test.ts"), "")
          yield* fs.writeFileString(path.join(dir, "p2", "b.test.ts"), "")

          const config = yield* TestConfig.decode(
            TestConfig.make({
              snapshots: false,
              projects: [
                { name: "inherits-false", root: "p1", files: "*.test.ts" },
                {
                  name: "overrides-opts",
                  root: "p2",
                  files: "*.test.ts",
                  snapshots: {
                    path: (file) => `${file}.custom.snap`,
                    directory: (file) => `${file}.assets`
                  }
                }
              ]
            })
          )

          const jobs = yield* TestConfig.jobs(config, { root: dir })
          Assert.isUndefined(jobs[0].snapshots)

          const customFsLayer = Assert.present(jobs[1].snapshots)
          yield* Effect.flatMap(TestSnapshot.Store, (store) =>
            Effect.all([
              store.set("hello", "world"),
              store.setFile("out.bin", new Uint8Array([1, 2, 3]))
            ])).pipe(Effect.provide(customFsLayer))

          Assert.isTrue(yield* fs.exists(path.join(dir, "p2", "b.test.ts.custom.snap")))
          Assert.isTrue(yield* fs.exists(path.join(dir, "p2", "b.test.ts.assets", "out.bin")))

          // snapshotLayer resolves identically for entries with or without file
          const resolvedDisabled = yield* TestConfig.snapshotLayer(
            config,
            { id: "p1/a.test.ts", file: "p1/a.test.ts", project: "inherits-false" },
            { root: dir }
          )
          Assert.isUndefined(resolvedDisabled)

          const resolvedEnabled = yield* TestConfig.snapshotLayer(
            config,
            { id: "p2/b.test.ts", file: "p2/b.test.ts", project: "overrides-opts" },
            { root: dir }
          )
          Assert.defined(resolvedEnabled)
          const loaded = yield* Effect.flatMap(TestSnapshot.Store, (store) => store.get("hello")).pipe(
            Effect.provide(resolvedEnabled)
          )
          Assert.some(loaded, "world")

          // virtual entry (file: undefined) gets undefined for file-backed setting, id for function setting
          const virtualConfig = yield* TestConfig.decode(
            TestConfig.make({
              projects: [
                { name: "fs-virtual", discover: TestDiscovery.make(() => Effect.succeed([{ id: "virtual:1" }])) },
                {
                  name: "fn-virtual",
                  discover: TestDiscovery.make(() => Effect.succeed([{ id: "virtual:2" }])),
                  snapshots: (id) => TestSnapshot.layerMemory({ id })
                }
              ]
            })
          )
          const virtualJobs = yield* TestConfig.jobs(virtualConfig, { root: dir })
          Assert.isUndefined(virtualJobs[0].snapshots)
          const virtualLayer = Assert.present(virtualJobs[1].snapshots)
          Assert.some(
            yield* Effect.flatMap(TestSnapshot.Store, (store) => store.get("id")).pipe(Effect.provide(virtualLayer)),
            "virtual:2"
          )
        }))
      })
    }
  )

  yield* Test.suite("configuration files")(function*() {
    // a file system where only `files` exist
    const existing = (files: ReadonlyArray<string>) =>
      Layer.merge(
        FileSystem.layerNoop({ exists: (file) => Effect.succeed(files.includes(file)) }),
        Path.layer
      )

    const finds = [
      {
        label: "the first of the file names in the directory",
        files: ["/repo/etest.config.mjs", "/repo/etest.config.js", "/repo/etest.config.mts"],
        directory: "/repo",
        found: Option.some("/repo/etest.config.mts")
      },
      {
        label: "etest.config.ts before the others",
        files: ["/repo/etest.config.mjs", "/repo/etest.config.ts"],
        directory: "/repo",
        found: Option.some("/repo/etest.config.ts")
      },
      {
        label: "the file of the nearest ancestor",
        files: ["/etest.config.ts", "/repo/etest.config.js"],
        directory: "/repo/packages/web",
        found: Option.some("/repo/etest.config.js")
      },
      {
        label: "a file at the root of the file system",
        files: ["/etest.config.ts"],
        directory: "/repo/packages",
        found: Option.some("/etest.config.ts")
      },
      { label: "none", files: ["/repo/test.config.ts"], directory: "/repo", found: Option.none() }
    ]
    for (const { directory, files, found, label } of finds) {
      yield* Test.test(`find: ${label}`)(function*() {
        Assert.equals(yield* TestConfig.find(directory).pipe(Effect.provide(existing(files))), found)
      })
    }

    const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/config/${name}`, import.meta.url))
    const loadError = (name: string) => Effect.flip(TestConfig.load(fixture(name))).pipe(Effect.provide(NodePath.layer))

    yield* Test.test("load: returns the default export of a configuration file")(function*() {
      const config = yield* TestConfig.load(fixture("valid.config.ts")).pipe(Effect.provide(NodePath.layer))
      Assert.strictEquals(config, validConfig)
    })

    yield* Test.test("load: fails for an invalid configuration, naming the file and the offending field")(
      function*() {
        const error = yield* loadError("invalid.config.ts")
        Assert.instanceOf(error, TestConfig.ConfigFileError)
        Assert.strictEquals(error.reason, "Invalid")
        Assert.strictEquals(error.file, fixture("invalid.config.ts"))
        Assert.includes(error.message, `${fixture("invalid.config.ts")} does not export a valid configuration`)
        Assert.includes(error.message, `at ["projects"][1]["name"]`)
      }
    )

    yield* Test.test("load: fails for a file without a default export")(function*() {
      const error = yield* loadError("no-default.config.ts")
      Assert.strictEquals(error.reason, "NoDefaultExport")
      Assert.includes(error.message, `${fixture("no-default.config.ts")} has no default export`)
    })

    const importFailures = [
      { name: "missing.config.ts", label: "that does not exist", cause: /Cannot find module|Module not found/ },
      { name: "throws.config.ts", label: "that throws when it is evaluated", cause: /boom in the configuration/ }
    ]
    for (const { cause, label, name } of importFailures) {
      yield* Test.test(`load: fails for a file ${label}`)(function*() {
        const error = yield* loadError(name)
        Assert.strictEquals(error.reason, "ImportFailed")
        Assert.startsWith(error.message, `could not import ${fixture(name)}: `)
        Assert.match(error.message, cause)
      })
    }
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
      Assert.isTrue(TestDiscovery.isDiscovery(custom))
      Assert.isFalse(TestDiscovery.isDiscovery({}))

      const config = yield* TestConfig.decode(
        TestConfig.make({
          projects: [{ name: "docs", root: "docs", discover: custom }]
        })
      )
      const jobs = yield* TestConfig.jobs(config, { root: "/repo" })
      Assert.equals(seenRoots, ["/repo/docs"])
      Assert.equals(
        jobs.map(({ file, id, project }) => ({ id, file, project })),
        [
          { id: "virtual:/repo/docs/suite-a", file: undefined, project: "docs" },
          { id: "/repo/docs/guide.md#0", file: "docs/guide.md", project: "docs" }
        ]
      )
    })
  })
})
