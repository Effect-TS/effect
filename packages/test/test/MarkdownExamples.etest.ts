import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { assert } from "@effect/vitest"
import { Effect, FileSystem, Layer, Path } from "effect"
import { Test, TestConfig, TestDiscovery, TestLoader, TestRunner, TestServices } from "effect/testing"
import { fileURLToPath } from "node:url"

const markdownRoot = fileURLToPath(new URL("../fixtures/markdown", import.meta.url))

interface Example {
  readonly name: string
  readonly body: string
}

const parseExamples = (markdown: string): ReadonlyArray<Example> => {
  const examples: Array<Example> = []
  const pattern = /```ts test(?: name="([^"]+)")?\n([\s\S]*?)```/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(markdown)) !== null) {
    examples.push({
      name: match[1] ?? `example ${examples.length + 1}`,
      body: match[2]
    })
  }
  return examples
}

// Rewrites top-level static named imports in an example block to `__vite_ssr_import__`
// so the worker asks the host loader for every module the example imports.
const transformExample = (body: string): string =>
  body.replace(
    /^\s*import\s+\{([^}]+)\}\s+from\s+"([^"]+)"\s*$/gm,
    (_line, specifiers: string, source: string) => {
      const destructured = specifiers
        .split(",")
        .map((part) => part.trim().replace(/\s+as\s+/, ": "))
        .join(", ")
      return `const { ${destructured} } = await __vite_ssr_import__(${JSON.stringify(source)})`
    }
  )

const markdownDiscovery: TestDiscovery.Discovery = TestDiscovery.make((root) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found: Array<TestDiscovery.Entry> = []
    for (const relative of yield* fs.glob("**/*.md", { root })) {
      const file = path.join(root, relative)
      const content = yield* fs.readFileString(file)
      if (parseExamples(content).length > 0) {
        found.push({ id: file, file })
      }
    }
    return found
  })
)

const markdownLoader: Layer.Layer<TestLoader.Loader, never, FileSystem.FileSystem | Path.Path> = Layer.effect(
  TestLoader.Loader,
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return TestLoader.Loader.of({
      load: (specifier, importer) => {
        if (specifier.endsWith(".md")) {
          return fs.readFileString(specifier).pipe(
            Effect.mapError((cause) => new TestLoader.LoadError({ specifier, cause })),
            Effect.map((content) => {
              const examples = parseExamples(content)
              const tests = examples.map((example) =>
                `  Test.fn(${JSON.stringify(example.name)})(async () => {\n${transformExample(example.body)}\n  })`
              )
              const code = [
                `const { Test } = await __vite_ssr_import__("effect/testing")`,
                `const root = Test.root(${JSON.stringify(path.basename(specifier))})([`,
                tests.join(",\n"),
                `])`,
                `__vite_ssr_exportName__("default", () => root)`
              ].join("\n")
              return TestLoader.Code.make({ url: specifier, code })
            })
          )
        }
        if (specifier.startsWith(".") && importer !== undefined) {
          return Effect.succeed(TestLoader.External.make({ url: path.resolve(path.dirname(importer), specifier) }))
        }
        return Effect.succeed(TestLoader.External.make({ url: specifier }))
      }
    })
  })
)

export default Test.root({ label: "Markdown examples", timeout: "30 seconds", layer: TestServices.live })(function*() {
  yield* Test.suite("custom discovery and loader")(function*() {
    yield* Test.test({
      label: "discovers Markdown files with examples and turns each marked example into a test",
      layer: Layer.mergeAll(NodeServices.layer, NodeTestRunner.layerThreads)
    })(function*() {
      const loader = Layer.provide(markdownLoader, NodeServices.layer)
      const config = yield* TestConfig.decode(
        TestConfig.make({
          projects: [{ name: "markdown", discover: markdownDiscovery, loader }]
        })
      )

      const jobs = yield* TestConfig.jobs(config, { root: markdownRoot })
      assert.deepStrictEqual(
        jobs.map((job) => ({ id: job.id, file: job.file, project: job.project })),
        [{ id: `${markdownRoot}/guide.md`, file: `${markdownRoot}/guide.md`, project: "markdown" }]
      )

      const summary = yield* TestRunner.run(jobs)
      assert.strictEqual(summary.passed, 1)
      assert.strictEqual(summary.failed, 1)
      assert.strictEqual(summary.failures[0]._tag, "Test")
      if (summary.failures[0]._tag === "Test") {
        assert.deepStrictEqual(summary.failures[0].test.labels, ["guide.md", "is wrong"])
      }
    })
  })
})
