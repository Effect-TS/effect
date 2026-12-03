// An example of discovering tests other than test files: the examples in
// Markdown files, marked "```ts test", run as tests. A discovery lists the
// Markdown files that have examples, and a Vite plugin answers for them: each
// file is a module exporting a suite with a test per example, and each example
// is a module of its own, whose imports resolve next to its file.
import { assert } from "@effect/vitest"

import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import { TestViteLoader } from "@effect/test"
import { Cause, Effect, FileSystem, Layer, Path, Stream } from "effect"
import { Test, TestConfig, TestDiscovery, type TestResult, TestRunner, TestServices, TestState } from "effect/testing"
import { readFile } from "node:fs/promises"
import { basename } from "node:path"
import { fileURLToPath } from "node:url"
import { type Plugin, transformWithOxc } from "vite"

const root = fileURLToPath(new URL("../fixtures/markdown", import.meta.url))

interface Example {
  readonly name: string
  readonly source: string
  // the line before its code, so its code keeps its lines in the file
  readonly line: number
}

const examplesOf = (markdown: string): ReadonlyArray<Example> =>
  Array.from(markdown.matchAll(/^```ts test(?: name="([^"]*)")?\n([\s\S]*?)^```$/gm), (match, index) => ({
    name: match[1] ?? `example ${index + 1}`,
    source: match[2],
    line: markdown.slice(0, match.index).split("\n").length
  }))

// The Markdown files with examples below the root of a project, each the
// entry of a job, by the module the plugin makes of it
const markdownExamples = TestDiscovery.make((root) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const entries: Array<TestDiscovery.Entry> = []
    for (const relative of yield* fs.glob("**/*.md", { root })) {
      const file = path.join(root, relative)
      if (examplesOf(yield* fs.readFileString(file)).length > 0) entries.push({ id: `${file}?examples`, file })
    }
    return entries
  })
)

// "<file>.md?examples" is a suite of the examples of a file, and
// "<file>.md?example=<n>" one of them
const markdownPlugin = (): Plugin => ({
  name: "markdown-examples",
  enforce: "pre",
  resolveId: (id) => /\.md\?(?:examples|example=\d+)$/.test(id) ? id : undefined,
  load: async (id) => {
    const match = /^(.*\.md)\?(?:examples|example=(\d+))$/.exec(id)
    if (match === null) return undefined
    const [, file, index] = match
    const examples = examplesOf(await readFile(file, "utf8"))
    if (index === undefined) {
      return [
        `import { Test } from "effect/testing"`,
        `export default Test.register(function*() {`,
        `  yield* Test.suite(${JSON.stringify(basename(file))})([`,
        ...examples.map((example, index) =>
          `    Test.fn(${JSON.stringify(example.name)})(() => import(${JSON.stringify(`${file}?example=${index}`)})),`
        ),
        `  ])`,
        `})`
      ].join("\n")
    }
    const example = examples[Number(index)]
    return transformWithOxc("\n".repeat(example.line) + example.source, file, { lang: "ts" })
  }
})

export default Test.register(function*() {
  yield* Test.suite("Markdown examples")(function*() {
    yield* Test.test({
      label: "a discovery lists the files with examples, and a loader makes each example a test",
      local: Layer.mergeAll(NodeServices.layer, NodeTestRunner.layerThreads, TestServices.live)
    })(function*() {
      const config = yield* TestConfig.decode({
        projects: [{
          name: "docs",
          root,
          discover: markdownExamples,
          loader: TestViteLoader.layer({ root, configFile: false, config: { plugins: [markdownPlugin()] } })
        }]
      })
      const jobs = yield* TestConfig.jobs(config, { root })
      // notes.md has no marked example
      assert.deepStrictEqual(jobs.map((job) => job.file), [`${root}/guide.md`])
      const events = yield* Stream.runCollect(TestRunner.stream(jobs))
      const [file] = events.reduce(TestState.update, TestState.empty).files.values()
      assert.deepStrictEqual([...file.tests.values()].map((test) => [test.labels, test.status]), [
        [["guide.md", "adds"], "passed"],
        [["guide.md", "is wrong"], "failed"]
      ])
      // the failure points at the line of the example in its file
      const wrong = file.tests.get("0/1")!.result as TestResult.Failure
      assert.include(Cause.pretty(wrong.cause), `${root}/guide.md:24:`)
    })
  })
})
