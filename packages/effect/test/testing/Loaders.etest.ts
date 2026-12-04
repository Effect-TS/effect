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
      yield* Test.test(`answers ${name} with a Native module of that url`)(function*() {
        const loader = yield* TestLoader.Loader
        assert.deepStrictEqual(yield* loader.load(specifier), TestLoader.Native.make({ url: specifier }))
        assert.deepStrictEqual(yield* TestLoader.native.load(specifier), TestLoader.Native.make({ url: specifier }))
      })
    }
  })

  yield* Test.suite({
    label: "layerImport",
    layer: TestLoader.layerImport.pipe(Layer.provide(TestLoader.layerNative))
  })(function*() {
    yield* Test.test("imports a Native module and keeps its root suite")(function*() {
      const importer = yield* TestLoader.Importer
      const root = yield* importer.import(TestLoader.Native.make({ url: mathSpecsUrl }))
      assert.isTrue(Test.isRoot(root))

      const report = yield* Test.run(root)
      assert.deepStrictEqual(outcomes(report), {
        "addition › adds": "Succeeded",
        "divides by zero": "Failed"
      })
    })

    const failingNativeCases = [
      ["missing file", missingUrl],
      ["file that throws on import", throwsOnLoadUrl],
      ["file without a default export", noDefaultUrl],
      ["file whose default export is not a root suite", notRootUrl]
    ] as const

    for (const [name, url] of failingNativeCases) {
      yield* Test.test(`fails with a LoadError naming the module for a ${name}`)(function*() {
        const importer = yield* TestLoader.Importer
        const error = yield* Effect.flip(importer.import(TestLoader.Native.make({ url })))
        assert.instanceOf(error, TestLoader.LoadError)
        assert.strictEqual(error.specifier, url)
        assert.include(error.message, url)
      })
    }

    yield* Test.test("fails with a LoadError for a Fetch module, as workers cannot evaluate fetched modules yet")(
      function*() {
        const importer = yield* TestLoader.Importer
        const error = yield* Effect.flip(
          importer.import(TestLoader.Fetch.make({ url: "virtual:fetched", code: "export const answer = 42" }))
        )
        assert.instanceOf(error, TestLoader.LoadError)
        assert.strictEqual(error.specifier, "virtual:fetched")
      }
    )
  })
})
