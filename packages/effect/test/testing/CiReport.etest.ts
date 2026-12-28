import { Cause, Duration, Stream } from "effect"
import { Xml } from "effect/encoding"
import { Assert, Test, type TestAnnotation } from "effect/testing"
import { TestCiReport, type TestReport } from "effect/testing/runner"

// Nodes, files and runs, by hand
const test = (
  labels: ReadonlyArray<string>,
  status: TestReport.Test["status"],
  extra?: Partial<TestReport.Test<TestAnnotation.Encoded>>
): TestReport.Test<TestAnnotation.Encoded> => ({
  _tag: "Test",
  id: labels.join("-"),
  labels,
  settings: {},
  status,
  annotations: {},
  attempts: [],
  ...extra
})

const suite = (
  labels: ReadonlyArray<string>,
  status: TestReport.Suite["status"],
  children: ReadonlyArray<TestReport.Node<TestAnnotation.Encoded>>,
  extra?: Partial<TestReport.Suite<TestAnnotation.Encoded>>
): TestReport.Suite<TestAnnotation.Encoded> => ({
  _tag: "Suite",
  id: labels.join("-") || "root",
  labels,
  status,
  annotations: {},
  children,
  ...extra
})

const fileOf = (
  path: string,
  status: TestReport.File["status"],
  root: TestReport.Node<TestAnnotation.Encoded> | undefined,
  extra?: Partial<TestReport.File<TestAnnotation.Encoded>>
): TestReport.File<TestAnnotation.Encoded> => ({
  _tag: "File",
  job: 0,
  id: `/repo/pkg/${path}`,
  file: path,
  status,
  ...(root === undefined ? {} : { root }),
  ...extra
})

const runOf = (
  files: ReadonlyArray<TestReport.File<TestAnnotation.Encoded>>
): TestReport.Run<TestAnnotation.Encoded> => ({ _tag: "Run", version: 1, status: "ended", files })

const failed = (message: string) => ({ _tag: "Failed" as const, cause: Cause.fail(message) })

const at = (line: number, column = 5) => ({ location: { file: "test/math.test.ts", line, column } })

// A file with a test of each way to end
const math = fileOf(
  "test/math.test.ts",
  "failed",
  suite([], "ended", [
    test(["adds"], "passed", { startedAt: 0, endedAt: 12, ...at(3) }),
    test(["divides"], "failed", { startedAt: 12, endedAt: 15, result: failed("not a number"), ...at(7, 9) }),
    test(["later"], "ignored", at(11)),
    test(["other"], "excluded", at(13)),
    test(["retries"], "passed", {
      ...at(15),
      attempts: [{ result: failed("timed out"), duration: Duration.millis(1), annotations: {} }]
    })
  ]),
  { startedAt: Date.UTC(2026, 11, 7, 10, 15, 30), endedAt: Date.UTC(2026, 11, 7, 10, 15, 30) + 1500 }
)

// A file that could not load, and one whose suite failed as a whole
const broken = runOf([
  fileOf("test/missing.test.ts", "failed", undefined, { job: 1, failure: Cause.fail("cannot find module") }),
  fileOf(
    "test/db.test.ts",
    "failed",
    suite(["db"], "failed", [test(["db", "reads"], "skipped")], { failure: Cause.fail("no connection") }),
    { job: 2 }
  )
])

// The elements of an XML document at a path, parsed back
const elementsOf = (xml: string, path: ReadonlyArray<string>) =>
  Stream.make(xml).pipe(
    Stream.pipeThroughChannel(Xml.decodeString()),
    Stream.pipeThroughChannel(Xml.elements(path)),
    Stream.runCollect
  )

const testcases = ["testsuites", "testsuite", "testcase"]

const childNames = (element: Xml.Element) =>
  element.children.flatMap((child) => typeof child === "string" ? [] : [child.name])

const textOf = (element: Xml.Element): string =>
  element.children.map((child) => typeof child === "string" ? child : textOf(child)).join("")

export default Test.root("TestCiReport")(function*() {
  yield* Test.test("junit has a case for each selected test, as it ended")(function*() {
    const cases = yield* elementsOf(TestCiReport.junit(runOf([math])), testcases)
    Assert.equals(
      cases.map((
        element
      ) => [element.attributes.name, element.attributes.line, element.attributes.time, childNames(element)]),
      [
        ["adds", "3", "0.012", []],
        ["divides", "7", "0.003", ["failure"]],
        ["later", "11", "0", ["skipped"]],
        ["retries", "15", "0", ["flakyFailure"]]
      ]
    )
    Assert.equals(cases[0].attributes, {
      name: "adds",
      classname: "test/math.test.ts",
      time: "0.012",
      file: "test/math.test.ts",
      line: "3"
    })
  })

  yield* Test.test("junit counts each file and the run, with when it started and how long it took")(function*() {
    const xml = TestCiReport.junit(runOf([math]))
    const [suiteElement] = yield* elementsOf(xml, ["testsuites", "testsuite"])
    const [suites] = yield* elementsOf(xml, ["testsuites"])
    Assert.equals(
      { ...suiteElement.attributes },
      {
        name: "test/math.test.ts",
        tests: "4",
        failures: "1",
        errors: "0",
        skipped: "1",
        time: "1.500",
        timestamp: "2026-12-07T10:15:30"
      }
    )
    Assert.equals(
      [suites.attributes.tests, suites.attributes.failures, suites.attributes.errors, suites.attributes.skipped],
      ["4", "1", "0", "1"]
    )
    Assert.startsWith(xml, `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites `)
  })

  yield* Test.test("a failure holds its first line, its error's name and the failure as text")(function*() {
    const [, divides, , retries] = yield* elementsOf(TestCiReport.junit(runOf([math])), testcases)
    const failure = divides.children.find((child): child is Xml.Element => typeof child !== "string")!
    Assert.equals(failure.attributes, { message: "Error: not a number", type: "Error" })
    Assert.strictEquals(
      textOf(failure),
      "Error: not a number\n   declared at test/math.test.ts:7:9\n   rerun: --file test/math.test.ts --id divides"
    )
    // a flaky test's earlier attempt, as Surefire writes it
    const flaky = retries.children.find((child): child is Xml.Element => typeof child !== "string")!
    Assert.equals(childNames(flaky), ["stackTrace"])
    Assert.strictEquals(flaky.attributes.message, "Error: timed out")
  })

  yield* Test.test("a failure that is no test's is a case of its own, with an error")(function*() {
    const xml = TestCiReport.junit(broken)
    const cases = yield* elementsOf(xml, testcases)
    Assert.equals(
      cases.map((element) => [element.attributes.classname, element.attributes.name, childNames(element)]),
      [
        ["test/missing.test.ts", "test/missing.test.ts", ["error"]],
        ["test/db.test.ts", "db > reads", ["skipped"]],
        ["test/db.test.ts", "db", ["error"]]
      ]
    )
    const suites = yield* elementsOf(xml, ["testsuites", "testsuite"])
    Assert.equals(suites.map((element) => [element.attributes.errors, element.attributes.skipped]), [["1", "0"], [
      "1",
      "1"
    ]])
  })

  yield* Test.test("junit escapes markup and drops what XML 1.0 does not allow")(function*() {
    for (
      const [label, name] of [
        [`a <b> & "c"`, `a <b> & "c"`],
        ["\x1b[31mred\x1b[39m", "red"],
        ["nul\x00 bell\x07 escape\x1b", "nul bell escape"],
        ["lone \u{D800} surrogate", "lone  surrogate"],
        ["tab\tand\nline", "tab\tand\nline"],
        ["emoji 🧪", "emoji 🧪"]
      ] as const
    ) {
      const run = runOf([
        fileOf("test/x.test.ts", "failed", test([label], "failed", { result: failed(`${label} broke`) }))
      ])
      const [element] = yield* elementsOf(TestCiReport.junit(run), testcases)
      const failure = element.children.find((child): child is Xml.Element => typeof child !== "string")!
      Assert.strictEquals(element.attributes.name, name)
      Assert.strictEquals(failure.attributes.message, `Error: ${name} broke`.split("\n")[0])
      Assert.strictEquals(textOf(failure).split("\n   rerun: ")[0], `Error: ${name} broke`)
    }
  })

  yield* Test.test("annotations are an error for each failure and a warning for each flaky test")(function*() {
    Assert.strictEquals(
      TestCiReport.githubAnnotations(runOf([math]), { directory: "packages/math" }),
      [
        "::error file=packages/math/test/math.test.ts,line=7,col=9,title=test/math.test.ts > divides::" +
        "Error: not a number%0A   declared at test/math.test.ts:7:9%0A   rerun: --file test/math.test.ts --id divides",
        "::warning file=packages/math/test/math.test.ts,line=15,col=5,title=flaky%3A test/math.test.ts > retries::" +
        "passed on attempt 2, after 1 failed attempt"
      ].join("\n")
    )
    Assert.strictEquals(
      TestCiReport.githubAnnotations(broken),
      [
        "::error title=test/missing.test.ts (file)::Error: cannot find module%0A   rerun: --file test/missing.test.ts",
        "::error title=test/db.test.ts > db (suite)::Error: no connection%0A   rerun: --file test/db.test.ts --id db"
      ].join("\n")
    )
  })

  yield* Test.test("annotations escape data and properties as GitHub reads them")(function*() {
    for (
      const [label, title, message] of [
        ["100%", "100%25", "100%25"],
        ["a: b, c", "a%3A b%2C c", "a: b, c"],
        ["one\ntwo\r", "one%0Atwo%0D", "one%0Atwo%0D"],
        ["\x1b[1mbold\x1b[22m", "bold", "bold"]
      ] as const
    ) {
      const run = runOf([fileOf("t.ts", "failed", test([label], "failed", { id: "x", result: failed(label) }))])
      Assert.strictEquals(
        TestCiReport.githubAnnotations(run),
        `::error title=t.ts > ${title}::Error: ${message}%0A   rerun: --file t.ts --id x`
      )
    }
  })

  yield* Test.test("a failure outside the root of the configuration is not placed on a file")(function*() {
    const run = runOf([
      fileOf(
        "t.ts",
        "failed",
        test(["far"], "failed", { result: failed("x"), location: { file: "/elsewhere/t.ts", line: 1, column: 1 } })
      )
    ])
    Assert.match(TestCiReport.githubAnnotations(run, { directory: "pkg" }), /^::error title=t\.ts > far::/)
  })

  yield* Test.test("the summary counts the run, and shows each failure where it is and its flaky tests")(function*() {
    Assert.strictEquals(
      TestCiReport.githubSummary(runOf([math]), { directory: "packages/math" }),
      [
        "## ❌ Tests failed",
        "",
        "| Files | Passed | Failed | Flaky | Ignored | Skipped |",
        "| ---: | ---: | ---: | ---: | ---: | ---: |",
        "| 1 | 2 | 1 | 1 | 1 | 0 |",
        "",
        "### Failures (1)",
        "",
        "#### `test/math.test.ts > divides` at `packages/math/test/math.test.ts:7`",
        "",
        "```",
        "Error: not a number",
        "   declared at test/math.test.ts:7:9",
        "   rerun: --file test/math.test.ts --id divides",
        "```",
        "",
        "### Flaky tests (1)",
        "",
        "- `packages/math/test/math.test.ts` `retries`: passed on attempt 2, after 1 failed attempt",
        ""
      ].join("\n")
    )
    Assert.match(
      TestCiReport.githubSummary(runOf([fileOf("t.ts", "passed", test(["a"], "passed"))])),
      /^## ✅ Tests passed\n/
    )
  })

  yield* Test.test("the summary fences code that holds backticks, and leaves out the failures that do not fit")(
    function*() {
      const run = runOf([
        fileOf(
          "t.ts",
          "failed",
          suite(
            [],
            "ended",
            Array.from(
              { length: 50 },
              (_, index) => test([`fails ${index}`], "failed", { result: failed(`\`\`\` ${"x".repeat(200)}`) })
            )
          )
        )
      ])
      const whole = TestCiReport.githubSummary(run)
      Assert.includes(whole, "\n````\nError: ``` x")
      const cut = TestCiReport.githubSummary(run, { maxBytes: 4096 })
      Assert.lessThanOrEqualTo(new TextEncoder().encode(cut).length, 4096)
      const kept = cut.split("\n#### ").length - 1
      Assert.isTrue(kept > 0 && kept < 50)
      Assert.includes(cut, `_Omitted ${50 - kept} failures to fit the summary._`)
    }
  )

  yield* Test.test("summary distinguishes interruption, no selection and a valid empty shard")(function*() {
    const empty = runOf([])
    Assert.includes(TestCiReport.githubSummary(empty), "No tests selected")
    Assert.includes(
      TestCiReport.githubSummary({ ...empty, shard: { index: 2, count: 2, selection: "same" } }),
      "Empty shard"
    )
    Assert.includes(TestCiReport.githubSummary({ ...empty, status: "stopped" }), "Tests interrupted")
    Assert.includes(TestCiReport.githubSummary({ ...empty, status: "running" }), "Tests incomplete")
  })

  yield* Test.test("omits unplaceable paths and keeps their diagnostics")(function*() {
    for (const file of ["../out.ts", "sub/../../out.ts", "\\\\server\\share\\out.ts", "..\\out.ts", "C:\\out.ts"]) {
      const run = runOf([fileOf(
        file,
        "failed",
        test(["x"], "failed", {
          result: failed("broken"),
          location: { file, line: 1, column: 1 }
        })
      )])
      const text = TestCiReport.githubAnnotations(run, { directory: "src" })
      Assert.notIncludes(text, "file=")
      Assert.includes(text, "Error: broken")
    }
  })

  yield* Test.test("bounds every summary and reports omitted flaky tests separately")(function*() {
    const retry = test(["界".repeat(500)], "passed", {
      attempts: [{ result: failed("retry"), annotations: {}, duration: Duration.millis(1) }]
    })
    const run = runOf([fileOf("x.ts", "passed", retry)])
    for (const maxBytes of [0, 1, 20, 64, 145, 200, 400]) {
      const text = TestCiReport.githubSummary(run, { maxBytes })
      Assert.lessThanOrEqualTo(new TextEncoder().encode(text).length, maxBytes)
    }
    const text = TestCiReport.githubSummary(run, { maxBytes: 400 })
    Assert.includes(text, "Omitted 1 flaky test")
    Assert.notIncludes(text, "0 more failure")
    const mixed = TestCiReport.githubSummary(runOf([...broken.files, ...run.files]), { maxBytes: 800 })
    Assert.includes(mixed, "cannot find module")
    Assert.includes(mixed, "Omitted 1 flaky test")
  })

  yield* Test.test("many separate backticks do not exhaust the stack")(function*() {
    const label = "`x".repeat(200000)
    const run = runOf([fileOf("x.ts", "failed", test([label], "failed", { id: "x", result: failed("broken") }))])
    Assert.includes(TestCiReport.githubSummary(run), "Error: broken")
  })
})
