import { assert } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { Test, TestLoader } from "effect/testing"
import * as mathSpecsModule from "./fixtures/math-specs.ts"
import { outcomes } from "./support.ts"

const mathSpecsUrl = new URL("./fixtures/math-specs.ts", import.meta.url).href
const noDefaultUrl = new URL("./fixtures/loaders/no-default.ts", import.meta.url).href
const notRootUrl = new URL("./fixtures/loaders/not-root.ts", import.meta.url).href
const throwsOnLoadUrl = new URL("./fixtures/loaders/throws-on-load.ts", import.meta.url).href
const missingUrl = new URL("./fixtures/loaders/does-not-exist.ts", import.meta.url).href

const makeMemoryLoader = (
  modules: Readonly<Record<string, TestLoader.Answer | TestLoader.LoadError>>,
  onLoad?: (specifier: string, importer: string | undefined) => void
): Layer.Layer<TestLoader.Importer> =>
  TestLoader.layerImport.pipe(
    Layer.provide(
      Layer.succeed(
        TestLoader.Loader,
        TestLoader.Loader.of({
          load: (specifier, importer) => {
            onLoad?.(specifier, importer)
            if (Object.hasOwn(modules, specifier)) {
              const entry = modules[specifier]
              return entry instanceof TestLoader.LoadError ? Effect.fail(entry) : Effect.succeed(entry)
            }
            return Effect.succeed(TestLoader.External.make({ url: specifier }))
          }
        })
      )
    )
  )

export default Test.root("Loaders")(function*() {
  yield* Test.suite("fromModule")(function*() {
    yield* Test.test("keeps the root suite of the default export, ignoring other exports")(function*() {
      const root = TestLoader.fromModule(mathSpecsModule)
      assert.strictEqual(root, mathSpecsModule.default)

      const synthetic = TestLoader.fromModule({
        default: Test.root("only")([Test.test("kept")(Effect.void)]),
        extraSpec: Test.test("ignored")(Effect.fail("must not run")),
        helper: () => 42
      })
      const report = yield* Test.run(synthetic)
      assert.deepStrictEqual(outcomes(report), { "only › kept": "Succeeded" })
    })

    const invalidModules: ReadonlyArray<readonly [string, object]> = [
      ["missing default export", { other: 1 }],
      ["default export is a plain suite", { default: Test.suite("s")([Test.test("t")(Effect.void)]) }],
      ["default export is a test case", { default: Test.test("t")(Effect.void) }],
      ["default export is not a spec", { default: 42 }]
    ]

    for (const [name, module] of invalidModules) {
      yield* Test.test(`throws a TypeError when ${name}`)(function*() {
        assert.throws(() => TestLoader.fromModule(module), TypeError)
      })
    }
  })

  yield* Test.suite({ label: "native loader", layer: TestLoader.layerNative })(function*() {
    const specifiers = [
      ["a relative path", "./math.etest.ts"],
      ["a file URL", mathSpecsUrl],
      ["a package specifier", "effect/testing"],
      ["a virtual specifier", "virtual:example"]
    ] as const

    for (const [name, specifier] of specifiers) {
      yield* Test.test(`answers ${name} with an External module of that url`)(function*() {
        const loader = yield* TestLoader.Loader
        assert.deepStrictEqual(yield* loader.load(specifier), TestLoader.External.make({ url: specifier }))
        assert.deepStrictEqual(yield* TestLoader.native.load(specifier), TestLoader.External.make({ url: specifier }))
      })
    }
  })

  yield* Test.suite({
    label: "External modules",
    layer: TestLoader.layerImport.pipe(Layer.provide(TestLoader.layerNative))
  })(function*() {
    yield* Test.test("layerImport imports an External module and keeps its root suite")(function*() {
      const importer = yield* TestLoader.Importer
      const root = yield* importer.import(TestLoader.External.make({ url: mathSpecsUrl }))
      assert.isTrue(Test.isRoot(root))

      const report = yield* Test.run(root)
      assert.deepStrictEqual(outcomes(report), {
        "addition › adds": "Succeeded",
        "divides by zero": "Failed"
      })
    })

    const failingExternalCases = [
      ["missing file", missingUrl],
      ["file that throws on import", throwsOnLoadUrl],
      ["file without a default export", noDefaultUrl],
      ["file whose default export is not a root suite", notRootUrl]
    ] as const

    for (const [name, url] of failingExternalCases) {
      yield* Test.test(`fails with a LoadError naming the module for a ${name}`)(function*() {
        const importer = yield* TestLoader.Importer
        const error = yield* Effect.flip(importer.import(TestLoader.External.make({ url })))
        assert.instanceOf(error, TestLoader.LoadError)
        assert.strictEqual(error.specifier, url)
        assert.include(error.message, url)
      })
    }
  })

  yield* Test.suite("Code modules")(function*() {
    const importCalls: Array<{ readonly specifier: string; readonly importer: string | undefined }> = []

    yield* Test.test({
      label: "evaluates Code and asks the loader for each module it imports",
      layer: makeMemoryLoader(
        {
          "virtual:math": TestLoader.Code.make({
            url: "virtual:math",
            code: `__vite_ssr_exportName__("double", () => (n) => n * 2)`
          })
        },
        (specifier, importer) => importCalls.push({ specifier, importer })
      )
    })(function*() {
      importCalls.length = 0
      const importer = yield* TestLoader.Importer
      const entry = TestLoader.Code.make({
        url: "virtual:entry",
        code: `
          const { Effect } = await __vite_ssr_import__("effect")
          const { Test } = await __vite_ssr_import__("effect/testing")
          const math = await __vite_ssr_import__("virtual:math")
          const root = Test.root("code")([
            Test.test("uses imported helper")(Effect.sync(() => {
              if (math.double(21) !== 42) throw new Error("expected 42")
            }))
          ])
          __vite_ssr_exportName__("default", () => root)
        `
      })

      const root = yield* importer.import(entry)
      const report = yield* Test.run(root)

      assert.deepStrictEqual(importCalls, [
        { specifier: "effect", importer: "virtual:entry" },
        { specifier: "effect/testing", importer: "virtual:entry" },
        { specifier: "virtual:math", importer: "virtual:entry" }
      ])
      assert.deepStrictEqual(outcomes(report), { "code › uses imported helper": "Succeeded" })
    })

    yield* Test.test({
      label: "evaluates each module once, however many modules import it",
      layer: makeMemoryLoader({
        "virtual:shared": TestLoader.Code.make({
          url: "virtual:shared",
          code: `
            const token = {}
            let count = 0
            const next = () => ++count
            __vite_ssr_exportName__("token", () => token)
            __vite_ssr_exportName__("next", () => next)
          `
        }),
        "virtual:left": TestLoader.Code.make({
          url: "virtual:left",
          code: `
            const shared = await __vite_ssr_import__("virtual:shared")
            __vite_ssr_exportName__("token", () => shared.token)
            __vite_ssr_exportName__("first", () => shared.next())
          `
        }),
        "virtual:right": TestLoader.Code.make({
          url: "virtual:right",
          code: `
            const shared = await __vite_ssr_import__("virtual:shared")
            __vite_ssr_exportName__("token", () => shared.token)
            __vite_ssr_exportName__("second", () => shared.next())
          `
        })
      })
    })(function*() {
      const importer = yield* TestLoader.Importer
      const entry = TestLoader.Code.make({
        url: "virtual:diamond",
        code: `
          const { Effect } = await __vite_ssr_import__("effect")
          const { Test } = await __vite_ssr_import__("effect/testing")
          const left = await __vite_ssr_import__("virtual:left")
          const right = await __vite_ssr_import__("virtual:right")
          const root = Test.root("once")([
            Test.test("shares one instance")(Effect.sync(() => {
              if (left.token !== right.token) throw new Error("evaluated twice")
              if (left.first !== 1 || right.second !== 2) throw new Error("unexpected counts")
            }))
          ])
          __vite_ssr_exportName__("default", () => root)
        `
      })

      const [first, second] = yield* Effect.all([importer.import(entry), importer.import(entry)])
      assert.strictEqual(first, second)
      const report = yield* Test.run(first)
      assert.deepStrictEqual(outcomes(report), { "once › shares one instance": "Succeeded" })
    })

    yield* Test.test({
      label: "modules that import each other see each other's exports",
      layer: makeMemoryLoader({
        "virtual:cycle-a": TestLoader.Code.make({
          url: "virtual:cycle-a",
          code: `
            const valueA = "from-a"
            __vite_ssr_exportName__("valueA", () => valueA)
            const b = await __vite_ssr_import__("virtual:cycle-b")
            __vite_ssr_exportName__("readB", () => () => b.valueB)
          `
        }),
        "virtual:cycle-b": TestLoader.Code.make({
          url: "virtual:cycle-b",
          code: `
            const valueB = "from-b"
            __vite_ssr_exportName__("valueB", () => valueB)
            const a = await __vite_ssr_import__("virtual:cycle-a")
            __vite_ssr_exportName__("readA", () => () => a.valueA)
          `
        })
      })
    })(function*() {
      const importer = yield* TestLoader.Importer
      const entry = TestLoader.Code.make({
        url: "virtual:cycle-entry",
        code: `
          const { Effect } = await __vite_ssr_import__("effect")
          const { Test } = await __vite_ssr_import__("effect/testing")
          const a = await __vite_ssr_import__("virtual:cycle-a")
          const b = await __vite_ssr_import__("virtual:cycle-b")
          const root = Test.root("cycle")([
            Test.test("reads mutual exports")(Effect.sync(() => {
              if (a.readB() !== "from-b") throw new Error("missing b")
              if (b.readA() !== "from-a") throw new Error("missing a")
            }))
          ])
          __vite_ssr_exportName__("default", () => root)
        `
      })

      const root = yield* importer.import(entry)
      const report = yield* Test.run(root)
      assert.deepStrictEqual(outcomes(report), { "cycle › reads mutual exports": "Succeeded" })
    })

    const missingLoaderError = new TestLoader.LoadError({
      specifier: "virtual:missing",
      cause: new Error("not found in memory")
    })

    yield* Test.test({
      label: "a module the loader cannot load fails with the loader's LoadError",
      layer: makeMemoryLoader({ "virtual:missing": missingLoaderError })
    })(function*() {
      const importer = yield* TestLoader.Importer
      const entry = TestLoader.Code.make({
        url: "virtual:entry-missing",
        code: `await __vite_ssr_import__("virtual:missing")`
      })

      const error = yield* Effect.flip(importer.import(entry))
      assert.strictEqual(error, missingLoaderError)
      assert.strictEqual(error.specifier, "virtual:missing")
    })

    yield* Test.test({
      label: "Code that throws fails with a LoadError of its module",
      layer: makeMemoryLoader({})
    })(function*() {
      const importer = yield* TestLoader.Importer
      const entry = TestLoader.Code.make({
        url: "virtual:throws",
        code: `throw new Error("code evaluation failed")`
      })

      const error = yield* Effect.flip(importer.import(entry))
      assert.instanceOf(error, TestLoader.LoadError)
      assert.strictEqual(error.specifier, "virtual:throws")
      assert.instanceOf(error.cause, Error)
      assert.strictEqual((error.cause as Error).message, "code evaluation failed")
    })
  })
})
