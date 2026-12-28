import { Effect } from "effect"
import { Assert, Test, type TestFailure } from "effect/testing"
import { type TestEvent, TestReport, TestRpc, TestRunner } from "effect/testing/runner"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { testOf } from "./fixtures/locations/helpers.ts"

const specsUrl = new URL("./fixtures/locations/specs.ts", import.meta.url).href
const specsFile = "fixtures/locations/specs.ts"

// The location of the call of `call` on the line marked `site: marker` in the
// source at `url`, reported as `file`
const siteIn = (url: string, file: string) => {
  const lines = readFileSync(fileURLToPath(url), "utf8").split("\n")
  return (marker: string, call: string): TestFailure.Location => {
    const line = lines.findIndex((text) => text.includes(`// site: ${marker}`))
    Assert.isTrue(line >= 0 && lines[line].includes(call))
    return { file, line: line + 1, column: lines[line].indexOf(call) + 1 }
  }
}

const site = siteIn(specsUrl, specsFile)

// The fixture's run
const runSpecs = (onEvent?: (event: TestEvent.RunEvent) => Effect.Effect<void>) =>
  Effect.map(
    TestRunner.run([{ id: specsUrl, file: specsFile }], { onEvent }),
    (run) => Assert.present(run.files[0])
  )

export default Test.root({ label: "locations", layer: TestRpc.layerWorkersInProcess() })(function*() {
  yield* Test.test("a suite and a test are located where they are declared, in the file of their job")(
    function*() {
      const file = yield* runSpecs()
      Assert.equals(TestReport.suite(file, ["located"])?.location, site("root", "root("))
      Assert.equals(TestReport.suite(file, ["located", "suite"])?.location, site("suite", "suite("))
      Assert.equals(TestReport.test(file, ["located", "suite", "test"])?.location, site("test", `test("test")`))
    }
  )

  yield* Test.test("a test a loop or a helper of another module makes is located where the file makes it")(
    function*() {
      const file = yield* runSpecs()
      Assert.equals(TestReport.test(file, ["located", "loop 1"])?.location, site("loop", "test(`loop"))
      Assert.equals(TestReport.test(file, ["located", "loop 2"])?.location, site("loop", "test(`loop"))
      Assert.equals(TestReport.test(file, ["located", "helper"])?.location, site("helper call", "testOf("))
      // the first frame in the file is in a helper of the file itself
      Assert.equals(TestReport.test(file, ["located", "inline"])?.location, site("inline helper", "test(label)"))
    }
  )

  yield* Test.test("the same helper stack resolves against the file of each run")(function*() {
    const here = siteIn(import.meta.url, fileURLToPath(import.meta.url))
    const specs = Test.root([
      testOf("first"), // site: first caller
      testOf("second") // site: second caller
    ])
    const local = yield* Test.run(specs, { file: import.meta.url })
    Assert.equals(TestReport.tests(local).map((test) => test.location), [
      here("first caller", "testOf("),
      here("second caller", "testOf(")
    ])
    const helpers = new URL("./fixtures/locations/helpers.ts", import.meta.url)
    const other = yield* Test.run(specs, { file: helpers.href })
    Assert.equals(TestReport.tests(other).map((test) => test.location?.file), [
      fileURLToPath(helpers),
      fileURLToPath(helpers)
    ])
  })

  yield* Test.test("a dynamic spec is located where it is called, and what it makes where that is declared")(
    function*() {
      const placeholders: Array<TestEvent.Node<unknown>> = []
      const file = yield* runSpecs((event) =>
        Effect.sync(() => {
          if (event._tag === "FileEvent" && event.event._tag === "Discovered" && event.event.root._tag === "Suite") {
            placeholders.push(...event.event.root.children.filter((child) => child._tag === "Dynamic"))
          }
        })
      )
      Assert.equals(placeholders.map((node) => node.location), [site("dynamic", "dynamic(")])
      Assert.equals(TestReport.test(file, ["located", "made"])?.location, site("dynamic", `test("made")`))
    }
  )

  yield* Test.test("every suite and test of a run is located")(function*() {
    const run = yield* TestRunner.run([{ id: specsUrl, file: specsFile }])
    Assert.equals(Array.from(TestReport.walk(run)).filter((node) => node.location === undefined), [])
  })

  yield* Test.test("in this process, specs are located outside effect/testing")(function*() {
    const here = siteIn(import.meta.url, fileURLToPath(import.meta.url))
    const specs = Test.suite("declared before")([ // site: suite in process
      Test.dynamic(Effect.sync(() => Test.test("made")(Effect.void))) // site: in process
    ])
    const report = yield* Test.run(specs)
    Assert.equals(TestReport.suite(report, ["declared before"])?.location, here("suite in process", "suite("))
    Assert.equals(TestReport.test(report, ["declared before", "made"])?.location, here("in process", "test("))
  })
})
