import { assert } from "@effect/vitest"

import { Effect, Layer } from "effect"

import { Test, TestExecutor, TestLoader } from "effect/testing"

import { fileURLToPath } from "node:url"

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))
const testing = fileURLToPath(new URL("../../src/testing/index.ts", import.meta.url))

// A loader that serves modules from memory, recording what it was asked
const loaderOf = (modules: Record<string, TestLoader.Answer>) => {
  const asked: Array<string> = []
  const layer = Layer.succeed(TestLoader.Loader, {
    load: (specifier, importer) =>
      Effect.suspend(() => {
        asked.push(`${specifier} from ${importer}`)
        return Object.hasOwn(modules, specifier)
          ? Effect.succeed(modules[specifier])
          : Effect.fail(new TestLoader.LoadError({ specifier, cause: new Error("no such module") }))
      })
  })
  return { asked, layer: TestLoader.layerImport.pipe(Layer.provide(layer)) }
}

const code = (url: string, ...lines: Array<string>) => TestLoader.Code.make({ url, code: lines.join("\n") })

// The lines of a test file that registers `specs`, as Vite compiles `export default`
const registers = (...specs: Array<string>) => [
  `const __vite_ssr_export_default__ = testing.Test.register(function*() {`,
  ...specs.map((spec) => `  yield* ${spec}`),
  `})`,
  `__vite_ssr_exportName__("default", () => __vite_ssr_export_default__)`
]

const runCode = Effect.fnUntraced(function*(modules: Record<string, TestLoader.Answer>, entry: string) {
  const importer = yield* TestLoader.Importer
  const specs = yield* importer.import(modules[entry])
  return yield* TestExecutor.run(specs)
})

const modules: Record<string, TestLoader.Answer> = {
  "/virtual/entry.ts": code(
    "/virtual/entry.ts",
    `const math = await __vite_ssr_import__("./math.ts")`,
    `const testing = await __vite_ssr_import__("effect/testing")`,
    ...registers(
      `testing.Test.test("adds", function*() { if (math.add(1, 2) !== 3) throw new Error("1 + 2 is not 3") })`,
      `testing.Test.test(__vite_ssr_import_meta__.filename, function*() {})`
    )
  ),
  "./math.ts": code("/virtual/math.ts", `__vite_ssr_exportName__("add", () => (a, b) => a + b)`),
  "effect/testing": TestLoader.External.make({ url: testing })
}
const { asked, layer } = loaderOf(modules)

export default Test.register(function*() {
  yield* Test.suite("TestLoader", [
    Test.test("fromModule builds what the default export registers, whatever else the file exports", function*() {
      const a = Test.test("a", Effect.void)
      const specs = Test.register(function*() {
        yield* Test.test("registered", Effect.void)
      })
      const built = yield* TestLoader.fromModule({ a, helper: () => {}, value: 1, default: specs })
      const summary = yield* TestExecutor.run(built)
      assert.strictEqual(summary.passed, 1)
    }),
    Test.test("fromModule fails when the default export is missing or not registered", function*() {
      const a = Test.test("a", Effect.void)
      for (const module of [{ a }, { default: a }, { default: Test.suite([a]) }]) {
        const error = yield* Effect.flip(TestLoader.fromModule(module))
        assert.match(String(error), /must be made by Test.register/)
      }
    }),
    Test.test("fromModule fails as building the specs fails", function*() {
      const specs = Test.register(function*() {
        yield* Effect.fail("no fixtures")
      })
      assert.strictEqual(yield* Effect.flip(TestLoader.fromModule({ default: specs })), "no fixtures")
    }),
    Test.suite("layerImport", [
      Test.test("imports an External module and keeps the specs it registers", function*() {
        const importer = yield* TestLoader.Importer
        const specs = yield* importer.import(TestLoader.External.make({ url: fixture("math-specs.ts") }))
        const summary = yield* TestExecutor.run(specs)
        assert.strictEqual(summary.passed, 1)
        assert.strictEqual(summary.failed, 1)
      }).pipe(Test.provide(loaderOf({}).layer)),
      Test.test("fails with a LoadError when the import fails", function*() {
        const importer = yield* TestLoader.Importer
        const error = yield* Effect.flip(importer.import(TestLoader.External.make({ url: "./does-not-exist.ts" })))
        assert.strictEqual(error.specifier, "./does-not-exist.ts")
      }).pipe(Test.provide(loaderOf({}).layer)),
      Test.test("fails with a LoadError when the file registers no specs", function*() {
        const modules: Record<string, TestLoader.Answer> = {
          "/plain.ts": code(
            "/plain.ts",
            `const testing = await __vite_ssr_import__("effect/testing")`,
            `__vite_ssr_exportName__("adds", () => testing.Test.test("adds", function*() {}))`
          ),
          "effect/testing": TestLoader.External.make({ url: testing })
        }
        const error = yield* Effect.flip(TestLoader.Importer.use((importer) => importer.import(modules["/plain.ts"])))
          .pipe(Effect.provide(loaderOf(modules).layer))
        assert.strictEqual(error.specifier, "/plain.ts")
        assert.match(String(error.cause), /must be made by Test.register/)
      }),
      Test.suite("Code", [
        Test.test("evaluates code, asking the host for each module it imports", function*() {
          const summary = yield* runCode(modules, "/virtual/entry.ts")
          assert.strictEqual(summary.passed, 2)
          assert.deepStrictEqual(asked, [
            "./math.ts from /virtual/entry.ts",
            "effect/testing from /virtual/entry.ts"
          ])
        }).pipe(Test.provide(layer))
      ]),
      Test.test("a module is evaluated once, however many modules import it", function*() {
        const modules: Record<string, TestLoader.Answer> = {
          "/entry.ts": code(
            "/entry.ts",
            `const a = await __vite_ssr_import__("/a.ts")`,
            `const b = await __vite_ssr_import__("/b.ts")`,
            `const testing = await __vite_ssr_import__("effect/testing")`,
            ...registers(
              `testing.Test.test("shares", function*() { if (a.shared !== b.shared) throw new Error("evaluated twice") })`
            )
          ),
          "/a.ts": code(
            "/a.ts",
            `const s = await __vite_ssr_import__("/shared.ts")`,
            `__vite_ssr_exportName__("shared", () => s.value)`
          ),
          "/b.ts": code(
            "/b.ts",
            `const s = await __vite_ssr_import__("/shared.ts")`,
            `__vite_ssr_exportName__("shared", () => s.value)`
          ),
          "/shared.ts": code("/shared.ts", `const value = {}`, `__vite_ssr_exportName__("value", () => value)`),
          "effect/testing": TestLoader.External.make({ url: testing })
        }
        const summary = yield* runCode(modules, "/entry.ts").pipe(Effect.provide(loaderOf(modules).layer))
        assert.strictEqual(summary.passed, 1)
      }),
      Test.test("modules that import each other see each other's exports", function*() {
        const modules: Record<string, TestLoader.Answer> = {
          "/entry.ts": code(
            "/entry.ts",
            `const a = await __vite_ssr_import__("/a.ts")`,
            `const testing = await __vite_ssr_import__("effect/testing")`,
            ...registers(
              `testing.Test.test("cycle", function*() { if (a.fromB !== "a") throw new Error(String(a.fromB)) })`
            )
          ),
          "/a.ts": code(
            "/a.ts",
            `const b = await __vite_ssr_import__("/b.ts")`,
            `__vite_ssr_exportName__("name", () => "a")`,
            `__vite_ssr_exportName__("fromB", () => b.fromA)`
          ),
          "/b.ts": code(
            "/b.ts",
            `const a = await __vite_ssr_import__("/a.ts")`,
            `__vite_ssr_exportName__("fromA", () => a.name)`
          ),
          "effect/testing": TestLoader.External.make({ url: testing })
        }
        const summary = yield* runCode(modules, "/entry.ts").pipe(Effect.provide(loaderOf(modules).layer))
        assert.strictEqual(summary.passed, 1)
      }),
      Test.test("a module the host can't load fails with the host's LoadError", function*() {
        const modules = { "/entry.ts": code("/entry.ts", `await __vite_ssr_import__("/missing.ts")`) }
        const error = yield* Effect.flip(runCode(modules, "/entry.ts").pipe(Effect.provide(loaderOf(modules).layer)))
        assert.strictEqual(error.specifier, "/missing.ts")
        assert.include(String(error.cause), "no such module")
      }),
      Test.test("code that throws fails with a LoadError of its module", function*() {
        const modules = { "/entry.ts": code("/entry.ts", `throw new Error("broken")`) }
        const error = yield* Effect.flip(runCode(modules, "/entry.ts").pipe(Effect.provide(loaderOf(modules).layer)))
        assert.strictEqual(error.specifier, "/entry.ts")
        assert.include(String(error.cause), "broken")
      })
    ])
  ])
})
