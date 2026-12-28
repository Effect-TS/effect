import { Effect, Layer } from "effect"
import { Assert, Test } from "effect/testing"
import { nativeSpecifier } from "effect/testing/internal/nativeSpecifier"
import { TestLoader } from "effect/testing/runner"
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
      Assert.strictEquals(root, mathSpecsModule.default)

      const synthetic = TestLoader.fromModule({
        default: Test.root("only")([Test.test("kept")(Effect.void)]),
        extraSpec: Test.test("ignored")(Effect.fail("must not run")),
        helper: () => 42
      })
      const report = yield* Test.run(synthetic)
      Assert.equals(outcomes(report), { "only › kept": "Succeeded" })
    })

    const invalidModules: ReadonlyArray<readonly [string, object]> = [
      ["missing default export", { other: 1 }],
      ["default export is a plain suite", { default: Test.suite("s")([Test.test("t")(Effect.void)]) }],
      ["default export is a test case", { default: Test.test("t")(Effect.void) }],
      ["default export is not a spec", { default: 42 }]
    ]

    for (const [name, module] of invalidModules) {
      yield* Test.test(`throws a TypeError when ${name}`)(function*() {
        Assert.throws(() => TestLoader.fromModule(module), TypeError)
      })
    }
  })

  yield* Test.suite({ label: "native loader", layer: TestLoader.layerNative })(function*() {
    yield* Test.test("encodes absolute paths without changing explicit URL semantics")(function*() {
      for (
        const [specifier, url] of [
          ["/tmp/a#b?c%20.ts", "file:///tmp/a%23b%3Fc%2520.ts"],
          ["C:\\tests\\a#b%20.ts", "file:///C:/tests/a%23b%2520.ts"],
          ["\\\\host\\share\\a#b.ts", "file://host/share/a%23b.ts"],
          ["file:///tmp/a%23b.ts?version=1#test", "file:///tmp/a%23b.ts?version=1#test"]
        ] as const
      ) {
        Assert.equals(yield* TestLoader.native.load(specifier), TestLoader.Native.make({ url: specifier }))
        Assert.strictEquals(nativeSpecifier(specifier), url)
      }
    })

    const specifiers = [
      ["a relative path", "./math.etest.ts"],
      ["a file URL", mathSpecsUrl],
      ["a package specifier", "effect/testing"],
      ["a virtual specifier", "virtual:example"]
    ] as const

    for (const [name, specifier] of specifiers) {
      yield* Test.test(`answers ${name} with a Native module of that url`)(function*() {
        const loader = yield* TestLoader.Loader
        Assert.equals(yield* loader.load(specifier), TestLoader.Native.make({ url: specifier }))
        Assert.equals(yield* TestLoader.native.load(specifier), TestLoader.Native.make({ url: specifier }))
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
      Assert.isTrue(Test.isRoot(root))

      const report = yield* Test.run(root)
      Assert.equals(outcomes(report), {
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
        Assert.instanceOf(error, TestLoader.LoadError)
        Assert.strictEquals(error.specifier, url)
        Assert.includes(error.message, url)
      })
    }

    yield* Test.test("fails with a LoadError naming a Fetch module, as the worker has no evaluator")(function*() {
      const importer = yield* TestLoader.Importer
      const error = yield* Effect.flip(
        importer.import(TestLoader.Fetch.make({ url: "virtual:fetched", code: "export const answer = 42" }))
      )
      Assert.instanceOf(error, TestLoader.LoadError)
      Assert.strictEquals(error.specifier, "virtual:fetched")
      Assert.includes(String(error.cause), "TestLoader.Evaluator")
    })
  })

  // An importer with an evaluator whose modules are named by their code:
  // `math` is the specs of `fixtures/math-specs.ts`, `import <specifier>` asks
  // the loader for the specifier and keeps its answer, `throw` fails, anything
  // else has no default export. `made` counts the evaluators made, `answers`
  // keeps what the loader answered: each importer counts its own, as tests
  // run at once. `Layer.fresh`, as the suite's importer is built from the same
  // `TestLoader.layerImport`.
  const makeImporter = () => {
    const made = { count: 0 }
    const answers: Array<TestLoader.Answer> = []
    const evaluator = Layer.succeed(TestLoader.Evaluator)({
      make: (loader) =>
        Effect.sync(() => {
          made.count++
          return (module: TestLoader.Fetch) => {
            if (module.code === "math") return Effect.succeed(mathSpecsModule)
            if (module.code === "throw") {
              return Effect.fail(new TestLoader.LoadError({ specifier: module.url, cause: new Error("boom") }))
            }
            if (module.code.startsWith("import ")) {
              return loader.load(module.code.slice("import ".length), module.url).pipe(
                Effect.map((answer) => {
                  answers.push(answer)
                  return mathSpecsModule
                })
              )
            }
            return Effect.succeed({ other: 1 })
          }
        })
    })
    const layer = Layer.fresh(TestLoader.layerImport).pipe(Layer.provide([TestLoader.layerNative, evaluator]))
    return { made, answers, layer } as const
  }
  const fetched = (code: string) => TestLoader.Fetch.make({ url: `virtual:${code}`, code })

  yield* Test.suite({ label: "layerImport with an evaluator", layer: makeImporter().layer })(function*() {
    yield* Test.test("evaluates a Fetch module with the evaluator and keeps its root suite")(function*() {
      const importer = yield* TestLoader.Importer
      const report = yield* Test.run(yield* importer.import(fetched("math")))
      Assert.equals(outcomes(report), {
        "addition › adds": "Succeeded",
        "divides by zero": "Failed"
      })
    })

    const mismatched = makeImporter()
    yield* Test.test({
      label: "rejects an incompatible transform before making the evaluator",
      layer: mismatched.layer
    })(function*() {
      const importer = yield* TestLoader.Importer
      const error = yield* Effect.flip(importer.import({ ...fetched("math"), format: "other" }))
      Assert.includes(String(error.cause), "other")
      Assert.strictEquals(mismatched.made.count, 0)
    })

    const answering = makeImporter()
    yield* Test.test({
      label: "gives the evaluator the loader, which answers what a fetched module imports",
      layer: answering.layer
    })(function*() {
      const importer = yield* TestLoader.Importer
      yield* importer.import(fetched("import ./dep.ts"))
      Assert.equals(answering.answers, [TestLoader.Native.make({ url: "./dep.ts" })])
    })

    const counting = makeImporter()
    yield* Test.test({ label: "makes one evaluator, the first time a file is fetched", layer: counting.layer })(
      function*() {
        const importer = yield* TestLoader.Importer
        yield* importer.import(TestLoader.Native.make({ url: mathSpecsUrl }))
        Assert.strictEquals(counting.made.count, 0)
        yield* importer.import(fetched("math"))
        yield* importer.import(fetched("import ./dep.ts"))
        Assert.strictEquals(counting.made.count, 1)
      }
    )

    yield* Test.test("fails with the evaluator's LoadError")(function*() {
      const importer = yield* TestLoader.Importer
      const error = yield* Effect.flip(importer.import(fetched("throw")))
      Assert.strictEquals(error.specifier, "virtual:throw")
      Assert.includes(String(error.cause), "boom")
    })

    yield* Test.test("fails with a LoadError naming a fetched file without a root suite")(function*() {
      const importer = yield* TestLoader.Importer
      const error = yield* Effect.flip(importer.import(fetched("other")))
      Assert.instanceOf(error, TestLoader.LoadError)
      Assert.strictEquals(error.specifier, "virtual:other")
      Assert.instanceOf(error.cause, TypeError)
    })
  })
})
