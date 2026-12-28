import { Cause, Duration, Effect } from "effect"
import { CliOutput } from "effect/cli"
import { Assert, Test, type TestAnnotation } from "effect/testing"
import { TestReport, TestReporter, TestRpc, TestRunner } from "effect/testing/runner"

const specsUrl = new URL("./fixtures/reporter/specs.ts", import.meta.url).href
const missingUrl = new URL("./fixtures/reporter/missing.ts", import.meta.url).href
const mathUrl = new URL("./fixtures/math-specs.ts", import.meta.url).href

// A run of the fixtures, with one of each way to end, and of a file that cannot load
const runFixture = TestRunner.run([
  { id: specsUrl, file: "fixtures/reporter/specs.ts", project: "unit" },
  { id: missingUrl, file: "fixtures/reporter/missing.ts" },
  { id: mathUrl, file: "fixtures/math-specs.ts" }
]).pipe(Effect.provide(TestRpc.layerWorkersInProcess()))

// The failure of `run` named by its labels, or of a file by its file
const failureOf = (run: TestReport.Run<TestAnnotation.Encoded>, name: string) =>
  Assert.present(
    TestReport.summarize(run).failures.find((failure) =>
      failure._tag === "Test"
        ? failure.test.labels.join(" > ") === name
        : failure._tag === "Suite"
        ? failure.suite.labels.join(" > ") === name
        : failure.file.file === name
    )
  )

// Text without the durations, which vary
const withoutDurations = (text: string): string => text.replace(/ \d+(\.\d+)?(ms|s)\b/g, "")

// oxlint-disable-next-line no-control-regex
const withoutEscapes = (text: string): string => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")

// A failure of a test with these compared values, as a digest holds it
const compared = (expected: unknown, actual: unknown): TestReport.FailureDigest => ({
  kind: "test",
  file: "math.test.ts",
  job: 0,
  id: "0123456789abcdef",
  labels: ["adds"],
  error: { name: "AssertionError", message: "not equal", expected, actual } as TestReport.FailureDigest["error"]
})

// Nodes and files of a run, by hand
const test = (
  labels: ReadonlyArray<string>,
  status: TestReport.Test["status"],
  extra?: Partial<TestReport.Test<TestAnnotation.Encoded>>
): TestReport.Test<TestAnnotation.Encoded> => ({
  _tag: "Test",
  id: labels.join("/"),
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
  children: ReadonlyArray<TestReport.Node<TestAnnotation.Encoded>>
): TestReport.Suite<TestAnnotation.Encoded> => ({
  _tag: "Suite",
  id: labels.join("/"),
  labels,
  status,
  annotations: {},
  children
})

const fileOf = (
  path: string,
  status: TestReport.File["status"],
  root: TestReport.Node<TestAnnotation.Encoded>,
  index = 0
): TestReport.File<TestAnnotation.Encoded> => ({
  _tag: "File",
  job: index,
  id: path,
  file: path,
  status,
  root,
  startedAt: 0,
  ...(status === "running" ? {} : { endedAt: 41 })
})

const runOf = (
  files: ReadonlyArray<TestReport.File<TestAnnotation.Encoded>>
): TestReport.Run<TestAnnotation.Encoded> => ({
  _tag: "Run",
  version: 1,
  status: "running",
  startedAt: 0,
  files
})

// A test that passed on its second attempt
const flaky = (labels: ReadonlyArray<string>) =>
  test(labels, "passed", {
    startedAt: 0,
    endedAt: 12,
    attempts: [{ result: { _tag: "Failed", cause: Cause.fail("boom") }, duration: Duration.millis(1), annotations: {} }]
  })

// A file running a suite, with one test running since 0, one that passed and one pending
const running = (path: string, index: number) =>
  fileOf(
    path,
    "running",
    suite([], "running", [
      suite(["registers"], "running", [
        test(["registers", "rebalances on join"], "running", { startedAt: 0 }),
        test(["registers", "joins"], "passed")
      ]),
      test(["idle"], "pending")
    ]),
    index
  )

const source = [
  "import { Effect } from \"effect\"",
  "",
  "  yield* Test.test(\"divides by zero\")(Effect.fail(\"not a number\"))",
  "})"
].join("\n")

export default Test.root("TestReporter")(function*() {
  yield* Test.test("the header names the root, how many files run, and the shard")(function*() {
    Assert.strictEquals(TestReporter.header("/repo", 647), " RUN  /repo · 647 files")
    Assert.strictEquals(
      TestReporter.header("/repo", 3, { shard: { index: 2, count: 4 } }),
      " RUN  /repo · 3 files · shard 2/4"
    )
    Assert.strictEquals(
      TestReporter.header("/repo", 1, { style: TestReporter.ansi }),
      "\x1b[46m\x1b[30m RUN \x1b[39m\x1b[49m \x1b[2m/repo · 1 file\x1b[22m"
    )
  })

  yield* Test.test("a file where everything passed is one line, with its flaky tests beneath it")(function*() {
    const passed = fileOf(
      "a.etest.ts",
      "passed",
      suite([], "ended", [test(["adds"], "passed"), test(["x"], "excluded")])
    )
    Assert.strictEquals(TestReporter.file(passed), " ✓ a.etest.ts (1 test) 41ms")
    const withFlaky = fileOf(
      "b.etest.ts",
      "passed",
      suite([], "ended", [
        suite(["buffers"], "ended", [flaky(["buffers", "drops oldest"]), test(["buffers", "keeps"], "passed")]),
        test(["skips"], "ignored")
      ])
    )
    Assert.strictEquals(
      TestReporter.file(withFlaky),
      " ✓ b.etest.ts (3 tests | 1 ignored) 41ms\n   ~ buffers > drops oldest 12ms · passed on attempt 2"
    )
  })

  yield* Test.test("a failed file keeps its tree: a suite with a failure expanded, one without it on a line")(
    function*() {
      const run = yield* runFixture
      Assert.strictEquals(
        withoutDurations(TestReporter.file(run.files[2])),
        [
          " ✗ fixtures/math-specs.ts (2 tests | 1 failed)",
          "   ✓ addition (1 test)",
          "   ✗ divides by zero"
        ].join("\n")
      )
      Assert.strictEquals(
        withoutDurations(TestReporter.file(run.files[0])),
        [
          " ✗ fixtures/reporter/specs.ts (6 tests | 2 failed | 1 ignored)",
          "   ✗ reporter (6 tests | 2 failed | 1 ignored)",
          "     ✓ passes",
          "     ↓ ignored",
          "     ✗ draws and fails",
          "     ✗ fails every attempt",
          "     ~ passes on its retry · passed on attempt 2",
          "     ✗ broken cleanup (1 test)",
          "       ✓ passes before it"
        ].join("\n")
      )
      Assert.startsWith(
        withoutDurations(TestReporter.file(run.files[1])),
        " ✗ fixtures/reporter/missing.ts (0 tests)\n   ✗ LoadError: could not load "
      )
    }
  )

  yield* Test.test("an expanded file shows every suite and test, those without a failure too")(function*() {
    const run = yield* runFixture
    Assert.strictEquals(
      withoutDurations(TestReporter.file(run.files[2], { expand: true })),
      [
        " ✗ fixtures/math-specs.ts (2 tests | 1 failed)",
        "   ✓ addition (1 test)",
        "     ✓ adds",
        "   ✗ divides by zero"
      ].join("\n")
    )
  })

  yield* Test.test("a failure reads as its FAIL head, its error, its frames and where it is declared")(function*() {
    const run = yield* runFixture
    const lines = TestReporter.failure(failureOf(run, "reporter > draws and fails")).split("\n")
    Assert.strictEquals(lines[0], " FAIL  fixtures/reporter/specs.ts > reporter > draws and fails")
    Assert.strictEquals(lines[1], "Error: drawn boom")
    Assert.isTrue(lines.slice(2, -1).every((line) => line.startsWith(" ❯ ")))
    Assert.strictEquals(lines.at(-1), "   declared at fixtures/reporter/specs.ts:13:15")
    Assert.isFalse(lines.some((line) => line.includes("rerun:")))
  })

  yield* Test.test("the FAIL head dims the separators and makes the last name bold")(function*() {
    Assert.strictEquals(
      TestReporter.failure(compared(1, 2), { style: TestReporter.ansi }).split("\n")[0],
      "\x1b[41m\x1b[30m FAIL \x1b[39m\x1b[49m math.test.ts\x1b[2m >\x1b[22m \x1b[1madds\x1b[22m"
    )
  })

  yield* Test.test("short compared values are a line each, and long ones a line diff")(function*() {
    Assert.strictEquals(
      TestReporter.failure(compared(2, { n: [1] })),
      " FAIL  math.test.ts > adds\nAssertionError: not equal\nexpected: 2\nactual:   {\"n\":[1]}"
    )
    const long = (last: number) => ({ name: "a value long enough not to fit on one line", items: [1, 2, last] })
    Assert.strictEquals(
      TestReporter.failure(compared(long(3), long(4))).split("\n").slice(2).join("\n"),
      [
        "- expected  + actual",
        "  {",
        "    \"name\": \"a value long enough not to fit on one line\",",
        "    \"items\": [",
        "      1,",
        "      2,",
        "-     3",
        "+     4",
        "    ]",
        "  }"
      ].join("\n")
    )
  })

  yield* Test.test("a test that failed after retries notes its earlier attempts")(function*() {
    const text = TestReporter.failure(failureOf(yield* runFixture, "reporter > fails every attempt"))
    Assert.includes(text, "\n   after 2 earlier attempts (2 failed, 0 passed)")
  })

  yield* Test.test("a failed suite and a failed file say their kind")(function*() {
    const run = yield* runFixture
    const suiteText = TestReporter.failure(failureOf(run, "reporter > broken cleanup"))
    Assert.startsWith(suiteText, " FAIL  fixtures/reporter/specs.ts > reporter > broken cleanup (suite)\n")
    Assert.includes(suiteText, "\nError: cleanup boom\n")

    const fileText = TestReporter.failure(failureOf(run, "fixtures/reporter/missing.ts"))
    Assert.startsWith(fileText, " FAIL  fixtures/reporter/missing.ts (file)\n")
    Assert.includes(fileText, "could not load")
  })

  yield* Test.test("a code frame marks the line, puts a caret beneath the column, and fits the width")(function*() {
    Assert.strictEquals(
      TestReporter.codeFrame({ file: "f.ts", line: 3, column: 15 }, source),
      [
        "      2|",
        "  >   3|   yield* Test.test(\"divides by zero\")(Effect.fail(\"not a number\"))",
        "       |               ^",
        "      4| })"
      ].join("\n")
    )
    // cut to the width, never wrapped
    const narrow = Assert.present(
      TestReporter.codeFrame({ file: "f.ts", line: 3, column: 15 }, source, { columns: 30 })
    )
    Assert.strictEquals(narrow.split("\n")[1], "  >   3|   yield* Test.test(…")
    Assert.isTrue(narrow.split("\n").every((line) => line.length < 30))
    // a column beyond the width moves the lines left, and the caret stays beneath it
    const right = Assert.present(TestReporter.codeFrame({ file: "f.ts", line: 3, column: 40 }, source, { columns: 30 }))
    const [, marked, caret] = right.split("\n")
    Assert.isTrue(right.split("\n").every((line) => line.length < 30))
    Assert.strictEquals(marked[caret.indexOf("^")], source.split("\n")[2][39])
    // a line the source does not have, no frame
    Assert.strictEquals(TestReporter.codeFrame({ file: "f.ts", line: 9, column: 1 }, source), undefined)
  })

  yield* Test.test("a failure shows the code frame of its first frame, or of its declaration, when the source reads")(
    function*() {
      const run = yield* runFixture
      const failure = failureOf(run, "divides by zero")
      Assert.equals(TestReporter.location(failure), { file: "fixtures/math-specs.ts", line: 8, column: 15 })
      const lines = (file: string) =>
        file === "fixtures/math-specs.ts" ? `${"\n".repeat(7)}${source.split("\n")[2]}` : undefined
      Assert.strictEquals(
        TestReporter.failure(failure, { source: lines }),
        [
          " FAIL  fixtures/math-specs.ts > divides by zero",
          "Error: not a number",
          "   declared at fixtures/math-specs.ts:8:15",
          "      7|",
          "  >   8|   yield* Test.test(\"divides by zero\")(Effect.fail(\"not a number\"))",
          "       |               ^"
        ].join("\n")
      )
      // a file that cannot be read has no frame
      Assert.isFalse(TestReporter.failure(failure, { source: () => undefined }).includes("|"))
    }
  )

  yield* Test.test("rules span the width, the title centred or at the end")(function*() {
    const centred = TestReporter.rule("Failed Tests 2", { align: "centre", columns: 40 })
    Assert.strictEquals(centred, "──────────── Failed Tests 2 ────────────")
    Assert.strictEquals(TestReporter.rule("[1/2]", { align: "end", columns: 20 }), "──────────────[1/2]─")
    Assert.strictEquals(TestReporter.rule("[1/2]", { align: "end" }).length, 80)
  })

  yield* Test.test("the summary counts files and tests, leaving out zero counts but passed tests")(function*() {
    const run = yield* runFixture
    const start = new Date(1000).toTimeString().slice(0, 8)
    Assert.strictEquals(
      TestReporter.summary({ ...run, startedAt: 1000, endedAt: 2500 }),
      [
        " Test Files  3 failed (3)",
        "      Tests  3 failed | 4 passed | 1 ignored | 1 flaky (8)",
        `   Start at  ${start}`,
        "   Duration  1.50s"
      ].join("\n")
    )
    const passed = runOf([fileOf("a.etest.ts", "passed", suite([], "ended", [test(["adds"], "passed")]))])
    Assert.strictEquals(
      TestReporter.summary({ ...passed, startedAt: undefined }),
      " Test Files  1 passed (1)\n      Tests  1 passed (1)"
    )
    Assert.strictEquals(
      TestReporter.summary({ _tag: "Run", version: 1, status: "ended", files: [], startedAt: 0, endedAt: 125_000 })
        .split("\n").at(-1),
      "   Duration  2m 5s"
    )
  })

  yield* Test.test("progress shows one line for each running file, then the counts")(function*() {
    const run = runOf([running("a.etest.ts", 0), running("b.etest.ts", 1)])
    Assert.strictEquals(
      TestReporter.progress(run, { now: 2400 }),
      [
        " ❯ a.etest.ts 1/3",
        " ❯ b.etest.ts 1/3",
        "",
        " Test Files  0 passed (2)",
        "      Tests  2 passed (6)",
        "   Duration  2.4s"
      ].join("\n")
    )
  })

  yield* Test.test("progress with tree shows each running file's suites and running tests, then the counts")(
    function*() {
      Assert.strictEquals(
        TestReporter.progress(runOf([running("a.etest.ts", 0)]), { now: 2400, tree: true }),
        [
          " ❯ a.etest.ts 1/3",
          "   ❯ registers 1/2",
          "     ⠋ rebalances on join 2.4s",
          "",
          " Test Files  0 passed (1)",
          "      Tests  1 passed (3)",
          "   Duration  2.4s"
        ].join("\n")
      )
    }
  )

  yield* Test.test(
    "progress with tree falls back to running tests, then file lines, then a count, then the counts alone"
  )(
    function*() {
      const run = runOf([0, 1, 2].map((index) => running(`f${index}.etest.ts`, index)))
      const body = (rows: number) =>
        TestReporter.progress(run, { now: 2400, rows, tree: true }).split("\n").slice(0, -4)
      Assert.strictEquals(body(24).length, 9)
      Assert.equals(body(12), [
        " ❯ f0.etest.ts 1/3",
        "   ⠋ registers > rebalances on join 2.4s",
        " ❯ f1.etest.ts 1/3",
        "   ⠋ registers > rebalances on join 2.4s",
        " ❯ f2.etest.ts 1/3",
        "   ⠋ registers > rebalances on join 2.4s"
      ])
      Assert.equals(body(8), [" ❯ f0.etest.ts 1/3", " ❯ f1.etest.ts 1/3", " ❯ f2.etest.ts 1/3"])
      Assert.equals(body(7), [" ❯ f0.etest.ts 1/3", " … and 2 more files"])
      Assert.equals(
        TestReporter.progress(run, { now: 2400, rows: 5, tree: true }).split("\n"),
        [" Test Files  0 passed (3)", "      Tests  3 passed (9)", "   Duration  2.4s"]
      )
      Assert.strictEquals(TestReporter.progress(run, { now: 2400, rows: 2, tree: true }), "      Tests  3 passed (9)")
    }
  )

  yield* Test.test("progress bounds multiline paths and wide labels by terminal cells")(function*() {
    const run = runOf([
      fileOf(
        "path\nfile.ts",
        "running",
        suite(["a\rb"], "running", [test(["a\rb", "x\t😀\n" + "界".repeat(40)], "running")])
      )
    ])
    const output = TestReporter.progress(run, { now: 1, tree: true, rows: 8, columns: 24 })
    Assert.strictEquals(output.split("\n").length, 7)
    Assert.includes(output, "path file.ts")
    Assert.includes(output, "a b")
    Assert.includes(output, "x 😀 ")
    for (const line of output.split("\n")) Assert.lessThan(CliOutput.displayWidth(line), 24)
  })

  yield* Test.test("progress stays shorter than the rows and narrower than the columns at any size")(function*() {
    const run = runOf(
      Array.from(
        { length: 30 },
        (_, index) => running(`packages/some-package/test/a/deeply/nested/directory/file-${index}.etest.ts`, index)
      )
    )
    for (const [columns, rows] of [[120, 40], [80, 24], [50, 10], [30, 6], [12, 3], [5, 2], [1, 1]]) {
      for (const [style, tree] of [[TestReporter.plain, false], [TestReporter.ansi, true]] as const) {
        const lines = withoutEscapes(TestReporter.progress(run, { now: 2400, columns, rows, style, tree })).split("\n")
        Assert.lessThan(lines.length, Math.max(2, rows), `${lines.length} lines at ${columns}x${rows}`)
        Assert.isTrue(
          lines.every((line) => line.length < Math.max(2, columns)),
          `a line too wide at ${columns}x${rows}`
        )
      }
    }
    // a path cut at its start, so its file name shows
    Assert.strictEquals(
      TestReporter.progress(run, { now: 2400, columns: 50, rows: 10 }).split("\n")[0],
      " ❯ …a/deeply/nested/directory/file-0.etest.ts 1/3"
    )
  })

  yield* Test.test("the ansi style colours the text that plain leaves as it is, and plain has no escapes")(function*() {
    const run = yield* runFixture
    const ansi = { style: TestReporter.ansi }
    const failure = failureOf(run, "reporter > draws and fails")
    const progressRun = runOf([running("a.etest.ts", 0), ...run.files])
    for (
      const [plain, coloured] of [
        [TestReporter.header("/repo", 3), TestReporter.header("/repo", 3, ansi)],
        [TestReporter.summary(run), TestReporter.summary(run, ansi)],
        [TestReporter.file(run.files[0]), TestReporter.file(run.files[0], ansi)],
        [
          TestReporter.failure(failure, { source: () => source }),
          TestReporter.failure(failure, { ...ansi, source: () => source })
        ],
        [
          TestReporter.progress(progressRun, { now: 2400, tree: true }),
          TestReporter.progress(progressRun, { now: 2400, tree: true, ...ansi })
        ]
      ]
    ) {
      Assert.notIncludes(plain, "\x1b")
      Assert.includes(coloured, "\x1b[")
      Assert.strictEquals(withoutEscapes(coloured), plain)
    }
  })

  yield* Test.test("rerunArguments returns command-line arguments for tests, suites, files and digest entries")(
    function*() {
      const run = yield* runFixture
      const test = Assert.present(TestReport.test(run.files[0], ["reporter", "draws and fails"]))
      const seed = Assert.present(TestReport.seedOf(test))
      const suite = Assert.present(TestReport.suite(run.files[0], ["reporter", "broken cleanup"]))

      Assert.equals(
        TestReporter.rerunArguments({ _tag: "Test", file: run.files[0], test }),
        ["--file", "fixtures/reporter/specs.ts", "--project", "unit", "--id", test.id, "--seed", String(seed)]
      )
      Assert.equals(
        TestReporter.rerunArguments({ _tag: "Suite", file: run.files[0], suite }),
        ["--file", "fixtures/reporter/specs.ts", "--project", "unit", "--id", suite.id]
      )
      Assert.equals(
        TestReporter.rerunArguments({
          _tag: "File",
          file: {
            _tag: "File",
            job: 0,
            id: "/repo/my tests/it's.test.ts",
            status: "failed",
            failure: Cause.fail("boom")
          }
        }),
        ["--file", "/repo/my tests/it's.test.ts"]
      )
      const entry = Assert.present(
        TestReport.digest(run).failures.find((entry) => entry.labels?.join(" > ") === "reporter > draws and fails")
      )
      Assert.equals(
        TestReporter.rerunArguments(entry),
        ["--file", "fixtures/reporter/specs.ts", "--project", "unit", "--id", test.id, "--seed", String(seed)]
      )
    }
  )
})
