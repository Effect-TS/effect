/**
 * One model of a run of tests, as Schemas: a {@link Run} of {@link File}s,
 * each with the tree of its suites and tests ({@link Node}), and on every
 * node how it is going or how it ended. {@link update} builds it from the
 * events of a run (`TestEvent.RunEvent`), so the same value is a live view of
 * a run in progress and the record of a finished one, which can be encoded
 * and stored. `TestRunner.run` returns the {@link Run} of the files it ran,
 * and `Test.run` the {@link Report} of the specs it ran in this process.
 *
 * **Example** (Reading a report)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 * import { TestReport } from "effect/testing/runner"
 *
 * const program = Effect.gen(function*() {
 *   const report = yield* Test.run(Test.suite("math")([Test.test("adds")(Effect.void)]))
 *   const adds = TestReport.test(report, ["math", "adds"])
 *   adds?.status // => "passed"
 *   TestReport.summarize(report).passed // => 1
 * })
 * ```
 *
 * **Example** (The run of files as it goes)
 *
 * ```ts
 * import { Stream } from "effect"
 * import { type TestEvent, TestReport } from "effect/testing/runner"
 *
 * declare const events: Stream.Stream<TestEvent.RunEvent>
 *
 * const runs = Stream.scan(events, TestReport.empty, TestReport.update)
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Cause from "../../Cause.ts"
import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Option from "../../Option.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as Schema from "../../Schema.ts"
import * as CheckReplay from "../internal/checkReplay.ts"
import { diagnostic as toJson, failureFields } from "../internal/inspection.ts"
import * as Location from "../internal/location.ts"
import * as Fold from "../internal/reportFold.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import * as TestFailure from "../TestFailure.ts"
import * as TestProperty from "../TestProperty.ts"
import * as TestSearch from "../TestSearch.ts"
import * as TestEvent from "./TestEvent.ts"
import * as TestResult from "./TestResult.ts"
import * as TestTelemetry from "./TestTelemetry.ts"

// -----------------------------------------------------------------------------
// The model
// -----------------------------------------------------------------------------

/**
 * A test of a run, as it is stored: with its annotations serialized.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Test = Schema.TaggedStruct("Test", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  settings: TestEvent.TestNode.fields.settings,
  status: Schema.Literals(["pending", "excluded", "running", "passed", "failed", "ignored", "skipped"]),
  result: Schema.optional(TestResult.Result),
  duration: Schema.optional(Schema.Duration),
  annotations: TestAnnotation.Encoded,
  attempts: Schema.Array(TestEvent.Attempt),
  startedAt: Schema.optional(Schema.Number),
  endedAt: Schema.optional(Schema.Number),
  location: Schema.optional(TestFailure.Location)
})

/**
 * A test of a run: its `id` and `labels`, as its events carry them, the
 * `settings` it overrides (excluding environment variables), how it is going, and where
 * it is declared (`location`), when it is known. Its id is a
 * hash of its labels, the same in every run while they stay the same.
 *
 * **Details**
 *
 * - `status` is `"pending"` once discovered, `"running"` once started, then
 *   how it ended: `"passed"`, `"failed"` or `"ignored"`. A test the run did
 *   not select is `"excluded"`, and one still pending when its file, or the
 *   run of its specs, ends is `"skipped"`, such as when the run bailed
 *   before it.
 * - `result` and `duration` are set once it ended, those of the attempt
 *   that decided its result, and `startedAt` and `endedAt` are the
 *   timestamps of its events.
 * - `annotations` are those it was declared with, such as its tags, until
 *   it ends, and then those it ended with, such as its telemetry.
 * - `attempts` are the attempts before the deciding one, in order, once it
 *   ended (`TestEvent.TestEnded`): those that failed and were retried, and
 *   those that passed and were repeated. It is flaky ({@link isFlaky}) when
 *   it passed after one of them failed.
 * - `A` is how its annotations are held: an `AnnotationMap` where the test
 *   ran, and `TestAnnotation.Encoded` once they crossed a process boundary,
 *   which is the form the schema stores. Read an encoded one with
 *   `TestAnnotation.decode` and the codec of the run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Test<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof Test>, "annotations" | "attempts">
{
  readonly annotations: A
  readonly attempts: ReadonlyArray<TestEvent.Attempt<A>>
}

/**
 * A suite of a run, as it is stored: with its annotations serialized.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Suite = Schema.TaggedStruct("Suite", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  status: Schema.Literals(["pending", "excluded", "running", "ended", "failed", "skipped"]),
  failure: Schema.optional(TestResult.FailureCause),
  annotations: TestAnnotation.Encoded,
  children: Schema.Array(Schema.suspend((): Schema.Codec<Node<TestAnnotation.Encoded>, unknown> => Node)),
  startedAt: Schema.optional(Schema.Number),
  endedAt: Schema.optional(Schema.Number),
  location: Schema.optional(TestFailure.Location)
})

/**
 * A suite of a run: its `id` and `labels`, as its events carry them, how it
 * is going, its children in order, and where it is declared (`location`),
 * when it is known.
 *
 * **Details**
 *
 * - `status` is `"pending"` once discovered, `"running"` once started and
 *   `"ended"` once it ended, or `"failed"` when it failed as a whole
 *   (`TestEvent.SuiteFailed`). A suite with no selected test beneath is
 *   `"excluded"`, and one still pending when its file, or the run of its
 *   specs, ends is `"skipped"`.
 * - `failure` is why it failed, every failure combined.
 * - `annotations` are what was recorded on it once it ended
 *   (`TestEvent.SuiteEnded`), such as what its `shared` layer and its hooks
 *   logged. `A` is how they are held, as for a {@link Test}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Suite<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof Suite>, "annotations" | "children">
{
  readonly annotations: A
  readonly children: ReadonlyArray<Node<A>>
}

/**
 * A spec of a run that is still to be made (`Test.dynamic`): its `id`, the
 * `labels` of the suites above it, and where `Test.dynamic` was called
 * (`location`), when it is known. It has no status of its
 * own: what it makes takes its place ({@link update}), and it stays when it
 * made nothing, such as under `ignore`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Dynamic = Schema.TaggedStruct("Dynamic", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  location: Schema.optional(TestFailure.Location)
})

/**
 * A spec of a run that is still to be made.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Dynamic extends Schema.Schema.Type<typeof Dynamic> {}

/**
 * A suite, a test or a spec still to be made of a run, as it is stored.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Node: Schema.Codec<Node<TestAnnotation.Encoded>, unknown> = Schema.Union([Suite, Test, Dynamic])

/**
 * A suite, a test or a spec still to be made of a run. The tree of the specs
 * of a file is its root node.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Node<A = TestAnnotation.AnnotationMap> = Suite<A> | Test<A> | Dynamic

/**
 * A file of a run, as it is stored.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const File = Schema.TaggedStruct("File", {
  job: Schema.Number,
  id: Schema.String,
  file: Schema.optional(Schema.String),
  project: Schema.optional(Schema.String),
  status: Schema.Literals(["queued", "running", "passed", "failed", "skipped"]),
  failure: Schema.optional(TestResult.FailureCause),
  root: Schema.optional(Node),
  startedAt: Schema.optional(Schema.Number),
  endedAt: Schema.optional(Schema.Number),
  annotations: Schema.optionalKey(TestAnnotation.Encoded)
})

/**
 * A file of a run.
 *
 * **Details**
 *
 * - `job` is the position of its job in the run, and `id`, `file` and
 *   `project` those of the job (`TestRunner.Job`): `id` is what its loader
 *   loaded, and `file` the path of the file, relative to the root of the
 *   configuration when `TestConfig.jobs` discovered it, so a stored run
 *   reads the same on another machine.
 * - `status` is `"queued"` until the file starts, `"running"` until it ends,
 *   then `"passed"`, or `"failed"` when a test or a suite in it failed or it
 *   could not run to its end. A file the run never started is `"skipped"`.
 * - `failure` is why it could not run to its end (`TestEvent.FileFailed`).
 * - `root` is the tree of its suites and tests, once discovered.
 * - `annotations` are what the runner recorded for the file when it ended
 *   (`TestEvent.FileEnded`): its spans in the trace of the run
 *   (`TestTelemetry.traces`), serialized with the codec of the run.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface File<out A = TestAnnotation.AnnotationMap> extends Omit<Schema.Schema.Type<typeof File>, "root"> {
  readonly root?: Node<A> | undefined
}

/**
 * The state of a {@link Run}: queued before it starts, running while its files
 * run, ended when every file ran or bailed to the run's end, or stopped when
 * the run was cancelled before it could end ({@link stop}).
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const RunStatus = Schema.Literals(["queued", "running", "ended", "stopped"])

/**
 * The state of a {@link Run}.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type RunStatus = Schema.Schema.Type<typeof RunStatus>

const Shard = Schema.Struct({
  index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  selection: Schema.String
})

/**
 * A run of files, as it is stored: encode it with the codec of the run,
 * the one its annotations were serialized with (`TestRunner.RunOptions`).
 *
 * **Example** (Storing a run as JSON)
 *
 * ```ts
 * import { Effect, Schema } from "effect"
 * import { TestReport, TestRpc, TestRunner } from "effect/testing/runner"
 *
 * const codec = Schema.toCodecJson(TestReport.Run)
 *
 * const program = Effect.gen(function*() {
 *   const run = yield* TestRunner.run([{ id: "/repo/test/math.test.ts" }])
 *   const text = JSON.stringify(yield* Schema.encodeEffect(codec)(run))
 *   const again = yield* Schema.decodeUnknownEffect(codec)(JSON.parse(text))
 * }).pipe(Effect.provide(TestRpc.layerWorkersInProcess()))
 * ```
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Run = Schema.TaggedStruct("Run", {
  version: Schema.Literal(1),
  shard: Schema.optional(Shard),
  sources: Schema.optional(Schema.Array(Schema.Struct({
    jobs: Schema.Array(Schema.Int),
    startedAt: Schema.optional(Schema.Number),
    endedAt: Schema.optional(Schema.Number),
    shard: Schema.optional(Shard),
    annotations: Schema.optionalKey(TestAnnotation.Encoded)
  }))),
  status: RunStatus,
  files: Schema.Array(File),
  startedAt: Schema.optional(Schema.Number),
  endedAt: Schema.optional(Schema.Number),
  annotations: Schema.optionalKey(TestAnnotation.Encoded)
})

/**
 * A run of files: its files in the order the run lists them
 * (`TestEvent.RunStarted`), or in the order they started when it does not,
 * and when it started and ended. `version` is the version of this model.
 *
 * **Details**
 *
 * CLI reports may include `shard` with a fingerprint of the unpartitioned selection.
 * A CLI merge keeps each input's run annotations and merged job positions in
 * `sources`. Use {@link sourceRuns} before calling `TestTelemetry.runTrace`.
 *
 * `annotations` are what the runner recorded for the run when it ended
 * (`TestEvent.RunEnded`): the root span of its trace (`TestTelemetry.traces`),
 * serialized with the codec of the run. `TestTelemetry.runTrace` joins it
 * with the spans of its files.
 *
 * `A` is how its annotations are held, as for a {@link Test}. A run of
 * `TestRunner` holds them encoded, and so can be encoded as it is
 * ({@link Run}); {@link serialize} encodes those of any other.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Run<out A = TestAnnotation.AnnotationMap> extends Omit<Schema.Schema.Type<typeof Run>, "files"> {
  readonly files: ReadonlyArray<File<A>>
}

/**
 * What specs that ran in this process reported (`Test.run`): the tree as it
 * ran, and every event of the run, in order.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Report<out A = TestAnnotation.AnnotationMap> {
  readonly _tag: "Report"
  readonly root: Node<A>
  readonly events: ReadonlyArray<TestEvent.Event<A>>
}

// -----------------------------------------------------------------------------
// The fold
// -----------------------------------------------------------------------------

/**
 * A run before anything happened.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const empty = Fold.empty

/**
 * A run that has been queued with its files, before it starts.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const queued = Fold.queued

/**
 * Adds an event of a run of files to the run.
 *
 * **Details**
 *
 * It is pure, so any view can fold the events of a run, and a run replays to
 * the same value. Results live on the nodes of each file's tree: an event
 * finds its node by the `labels` and `id` it carries. A later
 * `TestEvent.Discovered` puts what a dynamic spec made in the place of the
 * placeholder it names, and every node outside it keeps how it is going. Events of a
 * node the tree does not hold are left out, as a file reports its tree first.
 *
 * @stability unstable
 * @category updating
 * @since 4.3.0
 */
export const update = Fold.update

/**
 * Closes a run that was stopped before it ended: marks the run `"stopped"`,
 * closes every file, suite and test that was running, and marks what never
 * started `"skipped"`. Results already recorded stay as they are.
 *
 * **Details**
 *
 * A run that has already ended or stopped is returned unchanged.
 *
 * @stability unstable
 * @category updating
 * @since 4.3.0
 */
export const stop = Fold.stop

/**
 * One run of the files of several, such as the runs of the shards of a CI
 * matrix (`TestRunner.shard`) read back from their reports. It is pure, and
 * leaves annotations as they are, so it merges runs as they are stored
 * (`Run<TestAnnotation.Encoded>`) without decoding them.
 *
 * **Details**
 *
 * - `files`: the files of every run, run after run, each in the order of its
 *   run. A file in more than one run, the same `project` and `file`, or the
 *   same `id` when it has no `file`, is the one of the last run that has it,
 *   in the place where it first came. Each file's `job` is its position in
 *   the merged run.
 * - `status`: `"stopped"` when a run was stopped; otherwise `"ended"` when
 *   every run ended, `"queued"` when every run is queued, and `"running"`
 *   when some are and some are not. No runs make a {@link empty} run.
 * - `startedAt`: the earliest of the runs; `endedAt`: the latest, when the
 *   merged run ended or stopped.
 *
 * @stability unstable
 * @category combining
 * @since 4.3.0
 */
export const merge = Fold.merge

/**
 * Separates a CLI merge into independent runs for trace queries. Each
 * source has its own worker numbers, clock and run annotations. A single
 * report without source metadata is returned unchanged in a one-item array.
 *
 * @stability unstable
 * @category combining
 * @since 4.3.0
 */
export const sourceRuns = Fold.sourceRuns

/**
 * The report of a run of specs that ended, from its events, in the order
 * they happened: the tree they build as the tree of a file is built
 * ({@link update}), with what was still pending skipped.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const fromEvents = Fold.fromEvents

/**
 * Every node of a run, a file, a report or a tree, each suite before its
 * children, in the order of the tree, file after file.
 *
 * **Example** (The suites that failed)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 * import { TestReport } from "effect/testing/runner"
 *
 * const program = Effect.gen(function*() {
 *   const report = yield* Test.run(Test.suite("math")([Test.test("adds")(Effect.void)]))
 *   const failed = Array.from(TestReport.walk(report)).filter((node) =>
 *     node._tag === "Suite" && node.status === "failed"
 *   )
 * })
 * ```
 *
 * @stability unstable
 * @category getters
 * @since 4.3.0
 */
export const walk = Fold.walk

/**
 * Every test of a run, a file, a report or a tree, in the order of the
 * tree, file after file.
 *
 * @stability unstable
 * @category getters
 * @since 4.3.0
 */
export const tests = Fold.tests

// Whether `node` is the one `idOrLabels` names: a string is an id, and an
// array the labels of the node, all of them, in order
const isNamed = (node: Node<unknown>, idOrLabels: string | ReadonlyArray<string>): boolean =>
  typeof idOrLabels === "string"
    ? node.id === idOrLabels
    : node.labels.length === idOrLabels.length && node.labels.every((label, index) => label === idOrLabels[index])

/**
 * The test of a file, a report or a tree with this id, such as the id of the
 * test in an earlier run, or with these labels, all of them in order, such as
 * `["math", "adds"]`; `undefined` when there is none.
 *
 * **Details**
 *
 * Ids and labels are those of one file, so it looks in one: a {@link Run}
 * has no lookup, as two of its files may hold the same ones. Look in a file
 * of the run instead (`run.files`). A test's id is a hash of its labels, so
 * both name the same test in every run while its labels stay the same.
 *
 * **Example** (A test of a file of a run)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { TestReport, TestRpc, TestRunner } from "effect/testing/runner"
 *
 * const program = Effect.gen(function*() {
 *   const run = yield* TestRunner.run([{ id: "/repo/test/math.test.ts", file: "test/math.test.ts" }])
 *   const math = run.files.find((file) => file.file === "test/math.test.ts")
 *   const adds = math && TestReport.test(math, ["math", "adds"])
 * }).pipe(Effect.provide(TestRpc.layerWorkersInProcess()))
 * ```
 *
 * @stability unstable
 * @category getters
 * @since 4.3.0
 */
export const test = <A>(
  self: File<A> | Report<A> | Node<A>,
  idOrLabels: string | ReadonlyArray<string>
): Test<A> | undefined => {
  for (const node of walk(self)) {
    if (node._tag === "Test" && isNamed(node, idOrLabels)) return node
  }
  return undefined
}

/**
 * The suite of a file, a report or a tree with this id, or with these
 * labels, all of them in order; `undefined` when there is none. A suite
 * without a label has the labels of its parent, so labels find the first of
 * them, the parent; find it by its id instead. It looks in one file, as
 * {@link test} does.
 *
 * @stability unstable
 * @category getters
 * @since 4.3.0
 */
export const suite = <A>(
  self: File<A> | Report<A> | Node<A>,
  idOrLabels: string | ReadonlyArray<string>
): Suite<A> | undefined => {
  for (const node of walk(self)) {
    if (node._tag === "Suite" && isNamed(node, idOrLabels)) return node
  }
  return undefined
}

const defaultCodecFor = Schema.toCodecJson as RpcSerialization.CodecFor

/**
 * Reads optional search statistics using the report transport codec.
 *
 * @stability unstable
 * @category getters
 * @since 4.3.0
 */
export const searchOf = (
  test: Test<TestAnnotation.Encoded>,
  options?: { readonly codecFor?: RpcSerialization.CodecFor | undefined }
): TestSearch.Summary | undefined => {
  if (!Object.hasOwn(test.annotations, TestSearch.summary.id)) return undefined
  const codec = (options?.codecFor ?? defaultCodecFor)(TestSearch.summary.schema)
  return Option.getOrUndefined(Schema.decodeUnknownOption(codec)(test.annotations[TestSearch.summary.id]))
}

/**
 * The seed a test of a run drew its values from (`TestAnnotation.seed`),
 * read from its serialized annotations with `codecFor`, the codec of the run
 * (the JSON one by default); `undefined` when it drew none, or when the value
 * cannot be read. Running it again with this seed draws the same values.
 *
 * @stability unstable
 * @category getters
 * @since 4.3.0
 */
export const seedOf = (
  test: Test<TestAnnotation.Encoded>,
  options?: { readonly codecFor?: RpcSerialization.CodecFor | undefined }
): number | undefined => {
  if (!Object.hasOwn(test.annotations, TestAnnotation.seed.id)) return undefined
  const codec = (options?.codecFor ?? defaultCodecFor)(TestAnnotation.seed.schema)
  return Option.getOrUndefined(Schema.decodeUnknownOption(codec)(test.annotations[TestAnnotation.seed.id]))
}

// -----------------------------------------------------------------------------
// Summary
// -----------------------------------------------------------------------------

/**
 * Something that failed: a test, a suite that failed as a whole, or a file
 * that could not run to its end, as the node or the file of the model
 * itself. `file` is the file a test or a suite is in, when what was
 * summarized has files.
 *
 * @stability unstable
 * @category summary
 * @since 4.3.0
 */
export type Failure<A = TestAnnotation.AnnotationMap> =
  | { readonly _tag: "Test"; readonly file: File<A> | undefined; readonly test: Test<A> }
  | { readonly _tag: "Suite"; readonly file: File<A> | undefined; readonly suite: Suite<A> }
  | { readonly _tag: "File"; readonly file: File<A> }

/**
 * Whether a test is flaky: it passed, and an attempt before the one that
 * decided it failed (`attempts`).
 *
 * **When to use**
 *
 * Use when listing the tests of a run that passed only after a retry, such
 * as `TestReport.tests(run).filter(TestReport.isFlaky)`; {@link summarize}
 * counts them.
 *
 * @stability unstable
 * @category summary
 * @since 4.3.0
 */
export const isFlaky = <A>(self: Test<A>): boolean =>
  self.status === "passed" && self.attempts.some((attempt) => attempt.result._tag === "Failed")

/**
 * The counts of a run, a file or a tree, and what failed.
 *
 * **Details**
 *
 * - `passed`, `ignored`, `skipped` and `excluded` count tests by status.
 * - `flaky` counts the passed tests that are flaky ({@link isFlaky}), which
 *   `passed` counts too.
 * - `failed` counts failed tests, suites that failed as a whole, and files
 *   that could not run to their end. `failures` holds each of them, file
 *   after file: what failed beneath a suite before the suite, and the file
 *   last.
 *
 * @stability unstable
 * @category summary
 * @since 4.3.0
 */
export interface Summary<out A = TestAnnotation.AnnotationMap> {
  readonly passed: number
  readonly flaky: number
  readonly failed: number
  readonly ignored: number
  readonly skipped: number
  readonly excluded: number
  readonly failures: ReadonlyArray<Failure<A>>
}

/**
 * The summary of a run, a file, a report or a tree, as it is now: of a
 * finished run, or of one still going.
 *
 * @stability unstable
 * @category summary
 * @since 4.3.0
 */
export const summarize = <A>(self: Run<A> | File<A> | Report<A> | Node<A>): Summary<A> => {
  let passed = 0
  let flaky = 0
  let ignored = 0
  let skipped = 0
  let excluded = 0
  const failures: Array<Failure<A>> = []
  const visit = (node: Node<A>, file: File<A> | undefined): void => {
    switch (node._tag) {
      case "Dynamic":
        return
      case "Suite":
        for (const child of node.children) visit(child, file)
        if (node.status === "failed") failures.push({ _tag: "Suite", file, suite: node })
        return
      case "Test":
        switch (node.status) {
          case "passed":
            passed++
            if (isFlaky(node)) flaky++
            return
          case "ignored":
            ignored++
            return
          case "skipped":
            skipped++
            return
          case "excluded":
            excluded++
            return
          case "failed":
            failures.push({ _tag: "Test", file, test: node })
            return
        }
    }
  }
  const visitFile = (file: File<A>): void => {
    if (file.root !== undefined) visit(file.root, file)
    if (file.failure !== undefined) failures.push({ _tag: "File", file })
  }
  switch (self._tag) {
    case "Run":
      self.files.forEach(visitFile)
      break
    case "File":
      visitFile(self)
      break
    case "Report":
      visit(self.root, undefined)
      break
    default:
      visit(self, undefined)
  }
  return { passed, flaky, failed: failures.length, ignored, skipped, excluded, failures }
}

/**
 * Classifies a run independently of its transport status. A partial shard can
 * have no matches. Check the complete selection after merging the matrix.
 *
 * @stability unstable
 * @category getters
 * @since 4.3.0
 */
export const outcome = <A>(run: Run<A>, partial = run.shard !== undefined && run.shard.count > 1) => {
  if (run.status !== "ended") return { _tag: "Incomplete" } as const
  return Fold.outcome(summarize(run), partial)
}

// -----------------------------------------------------------------------------
// Bounded views: digest, search and show
// -----------------------------------------------------------------------------

const formatLocation = (location: TestFailure.Location | undefined): string | undefined =>
  location === undefined ? undefined : `${location.file}:${location.line}:${location.column}`

const fileNameOf = (file: File<unknown>): string => file.file ?? file.id

const isFrameworkFrame = (file: string): boolean => {
  const normalized = file.replaceAll("\\", "/")
  return (
    normalized.startsWith("node:") ||
    normalized.startsWith("internal/") ||
    normalized.includes("<anonymous>") ||
    normalized.includes("/node_modules/") ||
    normalized.includes("/packages/effect/src/") ||
    normalized.includes("/effect/dist/")
  )
}

const normalizeRoot = (root: string | undefined): string | undefined => {
  if (root === undefined) return undefined
  const normalized = Location.pathOf(root).replaceAll("\\", "/")
  return normalized.endsWith("/") ? normalized : `${normalized}/`
}

const extractFrames = (
  stack: string | undefined,
  file: File<unknown> | undefined,
  root: string | undefined,
  maxFrames: number
): ReadonlyArray<string> => {
  if (stack === undefined || maxFrames <= 0) return []
  const modulePath = file === undefined ? undefined : Location.pathOf(file.id).replaceAll("\\", "/")
  const displayFile = file?.file
  const normalizedRoot = normalizeRoot(root)
  const frames: Array<string> = []
  for (const line of stack.split("\n")) {
    const parsed = Location.frameOf(line)
    if (parsed === undefined) continue
    const frameFile = Location.pathOf(parsed.file).replaceAll("\\", "/")
    if (isFrameworkFrame(frameFile)) continue
    let shown = frameFile
    if (modulePath !== undefined && displayFile !== undefined && frameFile === modulePath) {
      shown = displayFile
    } else if (normalizedRoot !== undefined && frameFile.startsWith(normalizedRoot)) {
      shown = frameFile.slice(normalizedRoot.length)
    }
    const formatted = `${shown}:${parsed.line}:${parsed.column}`
    if (frames[frames.length - 1] !== formatted) frames.push(formatted)
    if (frames.length >= maxFrames) break
  }
  return frames
}

/**
 * Structured representation of an error from a failure cause: its `name`,
 * `message`, compared values (`actual`, `expected`, `operator`), timeout
 * `phase` and `unsettled`, worker `startup` details, invalid-spec `rule`, or
 * property-check `input` and `replay`.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const ErrorSummary = Schema.Struct({
  name: Schema.String,
  message: Schema.String,
  actual: Schema.optional(Schema.Json),
  expected: Schema.optional(Schema.Json),
  operator: Schema.optional(Schema.String),
  phase: Schema.optional(TestFailure.TimeoutPhase),
  unsettled: Schema.optional(Schema.Boolean),
  startup: Schema.optional(Schema.Struct({
    phase: TestFailure.WorkerStartupError.fields.phase,
    specifier: Schema.String
  })),
  rule: Schema.optional(TestFailure.InvalidSpecRule),
  input: Schema.optional(Schema.Json),
  diagnostic: Schema.optional(TestProperty.Diagnostic),
  check: Schema.optional(CheckReplay.Check),
  regression: Schema.optional(Schema.String),
  reproduced: Schema.optional(Schema.Boolean),
  replay: Schema.optional(Schema.String)
})

/**
 * Structured representation of an error from a failure cause.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface ErrorSummary extends Schema.Schema.Type<typeof ErrorSummary> {}

const summarizeValue = (value: unknown): { readonly error: ErrorSummary; readonly stack: string | undefined } => {
  if (value instanceof TestFailure.TimeoutError) {
    return {
      error: {
        name: "TimeoutError",
        message: value.message,
        phase: value.phase,
        ...(value.unsettled === undefined ? {} : { unsettled: value.unsettled })
      },
      stack: value.stack
    }
  }
  if (value instanceof TestFailure.WorkerStartupError) {
    return {
      error: {
        name: "WorkerStartupError",
        message: value.message,
        startup: { phase: value.phase, specifier: value.specifier }
      },
      stack: value.stack
    }
  }
  if (value instanceof TestFailure.InvalidSpecError) {
    return {
      error: { name: "InvalidSpecError", message: value.message, rule: value.rule },
      stack: value.stack
    }
  }
  if (value instanceof TestProperty.CheckError) {
    const falsified = value.result._tag === "Falsified" && (value.isViolation || !value.diagnostic)
      ? value.result
      : undefined
    return {
      error: {
        name: "CheckError",
        ...(value.diagnostic === undefined ? {} : { diagnostic: value.diagnostic }),
        ...(value.check === undefined ? {} : { check: value.check }),
        ...(value.regression === undefined ? {} : { regression: value.regression }),
        ...(value.result._tag === "RegressionFailed"
          ? { input: value.diagnostic?.reduced ?? toJson(value.result.input) }
          : {}),
        ...(value.reproduced ? { reproduced: true } : {}),
        message: value.message,
        ...(falsified === undefined
          ? {}
          : {
            input: value.diagnostic?.reduced ?? toJson(falsified.shrunkInput),
            ...(falsified.replay === null ? {} : { replay: falsified.replay })
          })
      },
      stack: value.stack
    }
  }
  if (
    value instanceof TestFailure.IncompleteError || value instanceof TestFailure.LeakError ||
    value instanceof TestFailure.NoTestsError || value instanceof TestFailure.UnexpectedPassError
  ) {
    return { error: { name: value._tag, message: value.message }, stack: value.stack }
  }
  if (typeof value === "object" && value !== null) {
    const fields = failureFields(value)
    return {
      error: {
        name: fields.name,
        message: fields.message ?? (fields.assertion ? "Assertion failed" : JSON.stringify(toJson(value))),
        ...(fields.actual === undefined ? {} : { actual: toJson(fields.actual) }),
        ...(fields.expected === undefined ? {} : { expected: toJson(fields.expected) }),
        ...(fields.operator === undefined ? {} : { operator: fields.operator })
      },
      stack: fields.stack
    }
  }
  return {
    error: { name: "Error", message: typeof value === "string" ? value : String(value) },
    stack: undefined
  }
}

const summarizeCause = (
  cause: Cause.Cause<unknown>,
  file: File<unknown> | undefined,
  root: string | undefined,
  maxFrames: number
): {
  readonly error: ErrorSummary
  readonly moreErrors: ReadonlyArray<ErrorSummary>
  readonly frames: ReadonlyArray<string>
} => {
  const extracted: Array<{ readonly error: ErrorSummary; readonly stack: string | undefined }> = []
  for (const reason of cause.reasons) {
    if (Cause.isFailReason(reason)) {
      extracted.push(summarizeValue(reason.error))
    } else if (Cause.isDieReason(reason)) {
      extracted.push(summarizeValue(reason.defect))
    }
  }
  if (extracted.length === 0) {
    const name = Cause.hasInterruptsOnly(cause) ? "Interrupted" : "Error"
    const message = Cause.hasInterruptsOnly(cause) ? "Interrupted" : Cause.pretty(cause)
    return { error: { name, message }, moreErrors: [], frames: [] }
  }
  const [first, ...rest] = extracted
  return {
    error: first.error,
    moreErrors: rest.map((item) => item.error),
    frames: first.stack === undefined ? [] : extractFrames(first.stack, file, root, maxFrames)
  }
}

const decodeTelemetry = <V>(
  encoded: TestAnnotation.Encoded,
  annotation: TestAnnotation.TestAnnotation<V>,
  codecFor: RpcSerialization.CodecFor | undefined
): V | undefined => {
  if (!Object.hasOwn(encoded, annotation.id)) return undefined
  const codec = (codecFor ?? defaultCodecFor)(annotation.schema)
  return Option.getOrUndefined(Schema.decodeUnknownOption(codec)(encoded[annotation.id]))
}

const queryLogsOf = (
  encoded: TestAnnotation.Encoded,
  codecFor: RpcSerialization.CodecFor | undefined,
  options: { readonly last: number; readonly spans: boolean }
): TestTelemetry.LogsResult =>
  TestTelemetry.queryLogs({
    logs: decodeTelemetry(encoded, TestTelemetry.logs, codecFor),
    ...(options.spans ? { traces: decodeTelemetry(encoded, TestTelemetry.traces, codecFor) } : {})
  }, { last: options.last })

const decodeTags = (
  encoded: TestAnnotation.Encoded,
  codecFor: RpcSerialization.CodecFor | undefined
): ReadonlyArray<string> => {
  if (!Object.hasOwn(encoded, TestAnnotation.tagged.id)) return []
  const codec = (codecFor ?? defaultCodecFor)(TestAnnotation.tagged.schema)
  return Option.getOrElse(Schema.decodeUnknownOption(codec)(encoded[TestAnnotation.tagged.id]), () => [])
}

const formatLogLine = (row: TestTelemetry.LogRow): string => `${row.severity.toUpperCase()} ${row.text}`

const otherAnnotations = (
  encoded: TestAnnotation.Encoded,
  omit: ReadonlySet<string>
): Record<string, Schema.Json> => {
  const result: Record<string, Schema.Json> = {}
  for (const [key, value] of Object.entries(encoded)) {
    if (omit.has(key)) continue
    result[key] = toJson(value)
  }
  return result
}

const commonPrefix = (lists: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<string> => {
  if (lists.length === 0) return []
  let prefix = lists[0]
  for (let index = 1; index < lists.length; index++) {
    const next = lists[index]
    let matched = 0
    while (matched < prefix.length && matched < next.length && prefix[matched] === next[matched]) matched++
    prefix = prefix.slice(0, matched)
    if (prefix.length === 0) break
  }
  return prefix
}

/**
 * The counts of a run ({@link Digest}).
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const Counts = Schema.Struct({
  files: Schema.Number,
  passed: Schema.Number,
  failed: Schema.Number,
  flaky: Schema.Number,
  ignored: Schema.Number,
  skipped: Schema.Number,
  excluded: Schema.Number
})

/**
 * The counts of a run.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface Counts extends Schema.Schema.Type<typeof Counts> {}

/**
 * The tail of a test's or suite's captured logs in a {@link Digest}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const LogTail = Schema.Struct({
  total: Schema.Number,
  last: Schema.Array(Schema.String)
})

/**
 * The tail of a test's or suite's captured logs.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface LogTail extends Schema.Schema.Type<typeof LogTail> {}

/**
 * Other tests that failed with the same cause, grouped onto one
 * {@link FailureDigest}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const SameCause = Schema.Struct({
  total: Schema.Number,
  first: Schema.Array(Schema.Array(Schema.String))
})

/**
 * Other tests that failed with the same cause.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface SameCause extends Schema.Schema.Type<typeof SameCause> {}

/**
 * One failure entry in a {@link Digest}: a failed test, suite, or file, with
 * structured error details, user stack frames, trailing log lines, and
 * optional {@link SameCause} grouping.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const FailureDigest = Schema.Struct({
  kind: Schema.Literals(["test", "suite", "file"]),
  file: Schema.String,
  job: Schema.Number,
  project: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  labels: Schema.optional(Schema.Array(Schema.String)),
  declared: Schema.optional(Schema.String),
  seed: Schema.optional(Schema.Number),
  earlierAttempts: Schema.optional(Schema.Struct({
    total: Schema.Number,
    failed: Schema.Number,
    passed: Schema.Number
  })),
  error: ErrorSummary,
  frames: Schema.optional(Schema.Array(Schema.String)),
  logs: Schema.optional(LogTail),
  sameCause: Schema.optional(SameCause)
})

/**
 * One failure entry in a {@link Digest}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface FailureDigest extends Schema.Schema.Type<typeof FailureDigest> {}

/**
 * A flaky test reported in a {@link Digest}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const FlakyEntry = Schema.Struct({
  file: Schema.String,
  job: Schema.Number,
  project: Schema.optional(Schema.String),
  id: Schema.String,
  labels: Schema.Array(Schema.String)
})

/**
 * A flaky test reported in a {@link Digest}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface FlakyEntry extends Schema.Schema.Type<typeof FlakyEntry> {}

/**
 * A test or file currently running in an in-progress {@link Digest}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const RunningEntry = Schema.Struct({
  file: Schema.String,
  job: Schema.Number,
  labels: Schema.Array(Schema.String),
  forMs: Schema.Number
})

/**
 * A test or file currently running in an in-progress {@link Digest}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface RunningEntry extends Schema.Schema.Type<typeof RunningEntry> {}

/**
 * A bounded, structured digest of a {@link Run}: its state, counts, duration,
 * grouped failures (with user stack frames and trailing logs), flaky tests,
 * and currently running tests when still in progress.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const Digest = Schema.Struct({
  state: RunStatus,
  counts: Counts,
  durationMs: Schema.optional(Schema.Number),
  failures: Schema.Array(FailureDigest),
  omittedFailures: Schema.optional(Schema.Number),
  flaky: Schema.Array(FlakyEntry),
  omittedFlaky: Schema.optional(Schema.Number),
  running: Schema.optional(Schema.Array(RunningEntry)),
  omittedRunning: Schema.optional(Schema.Number)
})

/**
 * A bounded, structured digest of a {@link Run}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface Digest extends Schema.Schema.Type<typeof Digest> {}

const logTailOf = (
  encoded: TestAnnotation.Encoded,
  maxLogs: number,
  codecFor: RpcSerialization.CodecFor | undefined
): LogTail | undefined => {
  const { rows, total } = queryLogsOf(encoded, codecFor, { last: maxLogs, spans: false })
  if (total === 0) return undefined
  return { total, last: rows.map(formatLogLine) }
}

const earlierAttemptsOf = (test: Test<unknown>): FailureDigest["earlierAttempts"] => {
  if (test.attempts.length === 0) return undefined
  const failed = test.attempts.filter((attempt) => attempt.result._tag === "Failed").length
  return { total: test.attempts.length, failed, passed: test.attempts.length - failed }
}

/**
 * Builds a single {@link FailureDigest} from a raw {@link Failure}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const failureDigest = (
  failure: Failure<TestAnnotation.Encoded>,
  options?: {
    readonly codecFor?: RpcSerialization.CodecFor | undefined
    readonly root?: string | undefined
    readonly maxFrames?: number | undefined
    readonly maxLogs?: number | undefined
  }
): FailureDigest => {
  const maxFrames = options?.maxFrames ?? 10
  const maxLogs = options?.maxLogs ?? 10
  const codecFor = options?.codecFor
  const root = options?.root
  switch (failure._tag) {
    case "Test": {
      const test = failure.test
      const file = failure.file
      const summarized = test.result?._tag === "Failed"
        ? summarizeCause(test.result.cause, file, root, maxFrames)
        : { error: { name: "Error", message: "test failed" }, moreErrors: [], frames: [] }
      const declared = formatLocation(test.location)
      const seed = seedOf(test, { codecFor })
      const logs = logTailOf(test.annotations, maxLogs, codecFor)
      const earlierAttempts = earlierAttemptsOf(test)
      return {
        kind: "test",
        file: file === undefined ? "" : fileNameOf(file),
        job: file?.job ?? 0,
        ...(file?.project === undefined ? {} : { project: file.project }),
        id: test.id,
        labels: test.labels,
        ...(declared === undefined ? {} : { declared }),
        ...(seed === undefined ? {} : { seed }),
        ...(earlierAttempts === undefined ? {} : { earlierAttempts }),
        error: summarized.error,
        ...(summarized.frames.length === 0 ? {} : { frames: summarized.frames }),
        ...(logs === undefined ? {} : { logs })
      }
    }
    case "Suite": {
      const suiteNode = failure.suite
      const file = failure.file
      const summarized = suiteNode.failure !== undefined
        ? summarizeCause(suiteNode.failure, file, root, maxFrames)
        : { error: { name: "Error", message: "suite failed" }, moreErrors: [], frames: [] }
      const declared = formatLocation(suiteNode.location)
      const logs = logTailOf(suiteNode.annotations, maxLogs, codecFor)
      return {
        kind: "suite",
        file: file === undefined ? "" : fileNameOf(file),
        job: file?.job ?? 0,
        ...(file?.project === undefined ? {} : { project: file.project }),
        id: suiteNode.id,
        labels: suiteNode.labels,
        ...(declared === undefined ? {} : { declared }),
        error: summarized.error,
        ...(summarized.frames.length === 0 ? {} : { frames: summarized.frames }),
        ...(logs === undefined ? {} : { logs })
      }
    }
    case "File": {
      const file = failure.file
      const summarized = file.failure !== undefined
        ? summarizeCause(file.failure, file, root, maxFrames)
        : { error: { name: "Error", message: "file failed" }, moreErrors: [], frames: [] }
      return {
        kind: "file",
        file: fileNameOf(file),
        job: file.job,
        ...(file.project === undefined ? {} : { project: file.project }),
        error: summarized.error,
        ...(summarized.frames.length === 0 ? {} : { frames: summarized.frames })
      }
    }
  }
}

/**
 * Produces a bounded, structured {@link Digest} of a {@link Run}: counts,
 * state, grouped failures (collapsing identical causes such as a failed
 * `beforeAll` into one entry), flaky tests, and running tests when the run is
 * still going.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const digest = (
  run: Run<TestAnnotation.Encoded>,
  options?: {
    readonly codecFor?: RpcSerialization.CodecFor | undefined
    readonly now?: number | undefined
    readonly root?: string | undefined
    readonly maxFailures?: number | undefined
    readonly maxFlaky?: number | undefined
    readonly maxRunning?: number | undefined
    readonly maxFrames?: number | undefined
    readonly maxLogs?: number | undefined
    readonly maxSameCause?: number | undefined
  }
): Digest => {
  const maxFailures = options?.maxFailures ?? 20
  const maxFlaky = options?.maxFlaky ?? 10
  const maxRunning = options?.maxRunning ?? 10
  const maxFrames = options?.maxFrames ?? 10
  const maxLogs = options?.maxLogs ?? 10
  const maxSameCause = options?.maxSameCause ?? 5
  const codecFor = options?.codecFor
  const root = options?.root

  const summary = summarize(run)

  // Group identical test failures within each file
  const grouped: Array<
    | { readonly _tag: "Single"; readonly entry: FailureDigest }
    | {
      readonly _tag: "Group"
      readonly file: File<TestAnnotation.Encoded>
      readonly tests: Array<Test<TestAnnotation.Encoded>>
      readonly first: FailureDigest
    }
  > = []
  const groupIndex = new Map<string, number>()

  for (const failure of summary.failures) {
    const entry = failureDigest(failure, { codecFor, root, maxFrames, maxLogs })
    if (failure._tag !== "Test" || failure.file === undefined) {
      grouped.push({ _tag: "Single", entry })
      continue
    }
    const key = [
      failure.file.job,
      entry.error.name,
      entry.error.message,
      entry.error.phase ?? "",
      entry.error.operator ?? "",
      entry.frames?.[0] ?? ""
    ].join("\0")
    const existing = groupIndex.get(key)
    if (existing === undefined) {
      groupIndex.set(key, grouped.length)
      grouped.push({ _tag: "Group", file: failure.file, tests: [failure.test], first: entry })
    } else {
      const slot = grouped[existing]
      if (slot._tag === "Group") slot.tests.push(failure.test)
    }
  }

  const allFailures: Array<FailureDigest> = grouped.map((item) => {
    if (item._tag === "Single" || item.tests.length === 1) {
      return item._tag === "Single" ? item.entry : item.first
    }
    const sameCause: SameCause = {
      total: item.tests.length,
      first: item.tests.slice(0, maxSameCause).map((test) => test.labels)
    }
    // Promote to a suite entry when every test failed before starting (shared / beforeAll failure)
    if (item.tests.every((test) => test.startedAt === undefined)) {
      const prefix = commonPrefix(item.tests.map((test) => test.labels))
      let ancestor: Suite<TestAnnotation.Encoded> | undefined
      for (let len = prefix.length; len >= 1; len--) {
        ancestor = suite(item.file, prefix.slice(0, len))
        if (ancestor !== undefined) break
      }
      if (ancestor !== undefined) {
        const declared = formatLocation(ancestor.location)
        const logs = logTailOf(ancestor.annotations, maxLogs, codecFor)
        return {
          kind: "suite",
          file: item.first.file,
          job: item.first.job,
          ...(item.first.project === undefined ? {} : { project: item.first.project }),
          id: ancestor.id,
          labels: ancestor.labels,
          ...(declared === undefined ? {} : { declared }),
          error: item.first.error,
          ...(item.first.frames === undefined ? {} : { frames: item.first.frames }),
          ...(logs === undefined ? {} : { logs }),
          sameCause
        }
      }
    }
    return { ...item.first, sameCause }
  })

  const shownFailures = allFailures.slice(0, Math.max(0, maxFailures))
  const omittedFailures = allFailures.length - shownFailures.length

  const allFlaky: Array<FlakyEntry> = []
  if (summary.flaky > 0) {
    for (const file of run.files) {
      const fileName = fileNameOf(file)
      for (const each of tests(file)) {
        if (!isFlaky(each)) continue
        allFlaky.push({
          file: fileName,
          job: file.job,
          ...(file.project === undefined ? {} : { project: file.project }),
          id: each.id,
          labels: each.labels
        })
      }
    }
  }
  const shownFlaky = allFlaky.slice(0, Math.max(0, maxFlaky))
  const omittedFlaky = allFlaky.length - shownFlaky.length

  let shownRunning: Array<RunningEntry> | undefined
  let omittedRunning: number | undefined
  if (run.status === "running") {
    const now = options?.now
    const active: Array<RunningEntry> = []
    for (const file of run.files) {
      if (file.endedAt !== undefined || file.status === "queued" || file.status === "skipped") continue
      const fileName = fileNameOf(file)
      const runningTests = tests(file).filter((test) => test.status === "running")
      if (runningTests.length > 0) {
        for (const test of runningTests) {
          const startedAt = test.startedAt ?? file.startedAt ?? run.startedAt
          const forMs = now !== undefined && startedAt !== undefined ? Math.max(0, now - startedAt) : 0
          active.push({ file: fileName, job: file.job, labels: test.labels, forMs })
        }
      } else {
        const startedAt = file.startedAt ?? run.startedAt
        const forMs = now !== undefined && startedAt !== undefined ? Math.max(0, now - startedAt) : 0
        active.push({ file: fileName, job: file.job, labels: [], forMs })
      }
    }
    shownRunning = active.slice(0, Math.max(0, maxRunning))
    const omitted = active.length - shownRunning.length
    if (omitted > 0) omittedRunning = omitted
  }

  const end = run.endedAt ?? (run.status === "running" ? options?.now : undefined)
  const durationMs = run.startedAt !== undefined && end !== undefined ? Math.max(0, end - run.startedAt) : undefined

  return {
    state: run.status,
    counts: {
      files: run.files.length,
      passed: summary.passed,
      failed: summary.failed,
      flaky: summary.flaky,
      ignored: summary.ignored,
      skipped: summary.skipped,
      excluded: summary.excluded
    },
    ...(durationMs === undefined ? {} : { durationMs }),
    failures: shownFailures,
    ...(omittedFailures > 0 ? { omittedFailures } : {}),
    flaky: shownFlaky,
    ...(omittedFlaky > 0 ? { omittedFlaky } : {}),
    ...(shownRunning === undefined ? {} : { running: shownRunning }),
    ...(omittedRunning === undefined ? {} : { omittedRunning })
  }
}

// -----------------------------------------------------------------------------
// Search
// -----------------------------------------------------------------------------

/**
 * The test status values {@link search} can filter by, including `"flaky"`.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const SearchStatus = Schema.Literals([
  "passed",
  "failed",
  "flaky",
  "ignored",
  "skipped",
  "excluded",
  "running",
  "pending"
])

/**
 * The test status values {@link search} can filter by.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export type SearchStatus = Schema.Schema.Type<typeof SearchStatus>

/**
 * A query for {@link search}: filter by `status`, `file` substring, `labels`
 * substring (case-insensitive), and `project`, then page with `limit` and
 * `cursor`.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const SearchQuery = Schema.Struct({
  status: Schema.optional(
    Schema.Array(SearchStatus).annotate({ description: "Keep the tests with one of these statuses." })
  ),
  file: Schema.optional(
    Schema.String.annotate({ description: "Keep the tests of the files whose path contains this." })
  ),
  labels: Schema.optional(
    Schema.String.annotate({ description: "Keep the tests whose labels contain this, whatever the case." })
  ),
  project: Schema.optional(Schema.String.annotate({ description: "Keep the tests of this project." })),
  limit: Schema.optional(
    Schema.Int.annotate({ description: "How many entries a page has. 50 by default, at most 200." })
  ),
  cursor: Schema.optional(Schema.String.annotate({ description: "The nextCursor of the page before." }))
})

/**
 * A query for {@link search}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface SearchQuery extends Schema.Schema.Type<typeof SearchQuery> {}

/**
 * One short test entry in a {@link SearchPage}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const SearchEntry = Schema.Struct({
  file: Schema.String,
  job: Schema.Number,
  project: Schema.optional(Schema.String),
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  status: Test.fields.status,
  flaky: Schema.optional(Schema.Boolean),
  durationMs: Schema.optional(Schema.Number),
  declared: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String)
})

/**
 * One short test entry in a {@link SearchPage}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface SearchEntry extends Schema.Schema.Type<typeof SearchEntry> {}

/**
 * A page of tests returned by {@link search}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const SearchPage = Schema.Struct({
  total: Schema.Number,
  items: Schema.Array(SearchEntry),
  remaining: Schema.Number,
  nextCursor: Schema.optional(Schema.String)
})

/**
 * A page of tests returned by {@link search}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface SearchPage extends Schema.Schema.Type<typeof SearchPage> {}

const matchesStatus = (test: Test<unknown>, statuses: ReadonlyArray<SearchStatus>): boolean =>
  statuses.some((status) => status === "flaky" ? isFlaky(test) : test.status === status)

const parseCursor = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0
  const parsed = Number(cursor)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0
}

/**
 * Searches the tests of a {@link Run} by status, file, labels, and project,
 * returning one bounded page of short entries ({@link SearchPage}) and a
 * cursor for the next page when more match.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const search = (
  run: Run<TestAnnotation.Encoded>,
  query: SearchQuery = {}
): SearchPage => {
  const statuses = query.status !== undefined && query.status.length > 0 ? query.status : undefined
  const labelNeedle = query.labels?.toLowerCase()
  const matched: Array<SearchEntry> = []

  for (const file of run.files) {
    if (query.project !== undefined && file.project !== query.project) continue
    const fileName = fileNameOf(file)
    if (query.file !== undefined && !fileName.includes(query.file)) continue
    for (const each of tests(file)) {
      if (statuses !== undefined && !matchesStatus(each, statuses)) continue
      if (labelNeedle !== undefined && !each.labels.join(" ").toLowerCase().includes(labelNeedle)) continue
      const flaky = isFlaky(each)
      const declared = formatLocation(each.location)
      const durationMs = each.duration === undefined ? undefined : Duration.toMillis(each.duration)
      let errorLine: string | undefined
      if (each.result?._tag === "Failed") {
        const { error } = summarizeCause(each.result.cause, file, undefined, 0)
        errorLine = error.message.length === 0 ? error.name : `${error.name}: ${error.message}`
      }
      matched.push({
        file: fileName,
        job: file.job,
        ...(file.project === undefined ? {} : { project: file.project }),
        id: each.id,
        labels: each.labels,
        status: each.status,
        ...(flaky ? { flaky: true } : {}),
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(declared === undefined ? {} : { declared }),
        ...(errorLine === undefined ? {} : { error: errorLine })
      })
    }
  }

  const limit = Math.min(200, Math.max(1, Math.floor(query.limit ?? 50)))
  const offset = Math.min(matched.length, parseCursor(query.cursor))
  const items = matched.slice(offset, offset + limit)
  const nextOffset = offset + items.length
  const remaining = matched.length - nextOffset
  return {
    total: matched.length,
    items,
    remaining,
    ...(remaining > 0 ? { nextCursor: String(nextOffset) } : {})
  }
}

// -----------------------------------------------------------------------------
// Show one test, suite or file in full
// -----------------------------------------------------------------------------

/**
 * Identifies one test, suite, or file within a {@link Run} for {@link show}.
 * Give `job` or `file` to narrow the file, and `id` or `labels` to name a
 * test or suite within it (or omit both to show the file itself).
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const ShowTarget = Schema.Struct({
  job: Schema.optional(Schema.Number),
  file: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  labels: Schema.optional(Schema.Array(Schema.String))
})

/**
 * Identifies one test, suite, or file within a {@link Run} for {@link show}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface ShowTarget extends Schema.Schema.Type<typeof ShowTarget> {}

/**
 * One earlier attempt of a test in {@link TestDetail}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const AttemptDetail = Schema.Struct({
  status: Schema.Literals(["passed", "failed", "ignored"]),
  durationMs: Schema.Number,
  error: Schema.optional(ErrorSummary),
  moreErrors: Schema.optional(Schema.Array(ErrorSummary)),
  frames: Schema.optional(Schema.Array(Schema.String)),
  logs: Schema.Array(TestTelemetry.LogRow),
  omittedLogs: Schema.optional(Schema.Number),
  annotations: Schema.Record(Schema.String, Schema.Json)
})

/**
 * One earlier attempt of a test in {@link TestDetail}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface AttemptDetail extends Schema.Schema.Type<typeof AttemptDetail> {}

const NodeCounts = Schema.Struct({
  passed: Schema.Number,
  failed: Schema.Number,
  flaky: Schema.Number,
  ignored: Schema.Number,
  skipped: Schema.Number,
  excluded: Schema.Number
})

/**
 * Full details of one test of a run ({@link show}).
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const TestDetail = Schema.TaggedStruct("Test", {
  file: Schema.String,
  job: Schema.Number,
  project: Schema.optional(Schema.String),
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  status: Test.fields.status,
  flaky: Schema.Boolean,
  declared: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Number),
  startedAt: Schema.optional(Schema.Number),
  endedAt: Schema.optional(Schema.Number),
  seed: Schema.optional(Schema.Number),
  tags: Schema.Array(Schema.String),
  settings: TestEvent.TestNode.fields.settings,
  error: Schema.optional(ErrorSummary),
  moreErrors: Schema.optional(Schema.Array(ErrorSummary)),
  frames: Schema.optional(Schema.Array(Schema.String)),
  logs: Schema.Array(TestTelemetry.LogRow),
  omittedLogs: Schema.optional(Schema.Number),
  annotations: Schema.Record(Schema.String, Schema.Json),
  attempts: Schema.Array(AttemptDetail)
})

/**
 * Full details of one test of a run.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface TestDetail extends Schema.Schema.Type<typeof TestDetail> {}

/**
 * Full details of one suite of a run ({@link show}).
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const SuiteDetail = Schema.TaggedStruct("Suite", {
  file: Schema.String,
  job: Schema.Number,
  project: Schema.optional(Schema.String),
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  status: Suite.fields.status,
  declared: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.Number),
  endedAt: Schema.optional(Schema.Number),
  counts: NodeCounts,
  error: Schema.optional(ErrorSummary),
  moreErrors: Schema.optional(Schema.Array(ErrorSummary)),
  frames: Schema.optional(Schema.Array(Schema.String)),
  logs: Schema.Array(TestTelemetry.LogRow),
  omittedLogs: Schema.optional(Schema.Number),
  annotations: Schema.Record(Schema.String, Schema.Json)
})

/**
 * Full details of one suite of a run.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface SuiteDetail extends Schema.Schema.Type<typeof SuiteDetail> {}

/**
 * Full details of one file of a run ({@link show}).
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const FileDetail = Schema.TaggedStruct("File", {
  file: Schema.String,
  job: Schema.Number,
  project: Schema.optional(Schema.String),
  id: Schema.String,
  status: File.fields.status,
  startedAt: Schema.optional(Schema.Number),
  endedAt: Schema.optional(Schema.Number),
  counts: NodeCounts,
  error: Schema.optional(ErrorSummary),
  moreErrors: Schema.optional(Schema.Array(ErrorSummary)),
  frames: Schema.optional(Schema.Array(Schema.String))
})

/**
 * Full details of one file of a run.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export interface FileDetail extends Schema.Schema.Type<typeof FileDetail> {}

/**
 * Full details of one test, suite, or file returned by {@link show}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const Detail = Schema.Union([TestDetail, SuiteDetail, FileDetail])

/**
 * Full details of one test, suite, or file returned by {@link show}.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export type Detail = Schema.Schema.Type<typeof Detail>

const builtInSuiteAnnotations = new Set([
  TestTelemetry.traces.id,
  TestTelemetry.logs.id,
  TestTelemetry.metrics.id,
  TestTelemetry.fibers.id
])

const builtInTestAnnotations = new Set([
  ...builtInSuiteAnnotations,
  TestAnnotation.tagged.id,
  TestAnnotation.seed.id
])

const boundLogs = (
  encoded: TestAnnotation.Encoded,
  codecFor: RpcSerialization.CodecFor | undefined,
  maxLogs: number
): { readonly logs: ReadonlyArray<TestTelemetry.LogRow>; readonly omittedLogs: number | undefined } => {
  const { rows, omitted } = queryLogsOf(encoded, codecFor, { last: maxLogs, spans: true })
  return { logs: rows, omittedLogs: omitted === 0 ? undefined : omitted }
}

const showTestNode = (
  file: File<TestAnnotation.Encoded>,
  node: Test<TestAnnotation.Encoded>,
  codecFor: RpcSerialization.CodecFor | undefined,
  root: string | undefined,
  maxFrames: number,
  maxLogs: number
): TestDetail => {
  const declared = formatLocation(node.location)
  const durationMs = node.duration === undefined ? undefined : Duration.toMillis(node.duration)
  const seed = seedOf(node, { codecFor })
  const tags = decodeTags(node.annotations, codecFor)
  const { logs, omittedLogs } = boundLogs(node.annotations, codecFor, maxLogs)
  const causeInfo = node.result?._tag === "Failed"
    ? summarizeCause(node.result.cause, file, root, maxFrames)
    : undefined
  const attempts: Array<AttemptDetail> = node.attempts.map((attempt) => {
    const attemptLogs = boundLogs(attempt.annotations, codecFor, maxLogs)
    const attemptCause = attempt.result._tag === "Failed"
      ? summarizeCause(attempt.result.cause, file, root, maxFrames)
      : undefined
    return {
      status: attempt.result._tag === "Succeeded" ? "passed" : attempt.result._tag === "Ignored" ? "ignored" : "failed",
      durationMs: Duration.toMillis(attempt.duration),
      ...(attemptCause === undefined ? {} : {
        error: attemptCause.error,
        ...(attemptCause.moreErrors.length === 0 ? {} : { moreErrors: attemptCause.moreErrors }),
        ...(attemptCause.frames.length === 0 ? {} : { frames: attemptCause.frames })
      }),
      logs: attemptLogs.logs,
      ...(attemptLogs.omittedLogs === undefined ? {} : { omittedLogs: attemptLogs.omittedLogs }),
      annotations: otherAnnotations(attempt.annotations, builtInSuiteAnnotations)
    }
  })

  return {
    _tag: "Test",
    file: fileNameOf(file),
    job: file.job,
    ...(file.project === undefined ? {} : { project: file.project }),
    id: node.id,
    labels: node.labels,
    status: node.status,
    flaky: isFlaky(node),
    ...(declared === undefined ? {} : { declared }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(node.startedAt === undefined ? {} : { startedAt: node.startedAt }),
    ...(node.endedAt === undefined ? {} : { endedAt: node.endedAt }),
    ...(seed === undefined ? {} : { seed }),
    tags,
    settings: node.settings,
    ...(causeInfo === undefined ? {} : {
      error: causeInfo.error,
      ...(causeInfo.moreErrors.length === 0 ? {} : { moreErrors: causeInfo.moreErrors }),
      ...(causeInfo.frames.length === 0 ? {} : { frames: causeInfo.frames })
    }),
    logs,
    ...(omittedLogs === undefined ? {} : { omittedLogs }),
    annotations: otherAnnotations(node.annotations, builtInTestAnnotations),
    attempts
  }
}

const showSuiteNode = (
  file: File<TestAnnotation.Encoded>,
  node: Suite<TestAnnotation.Encoded>,
  codecFor: RpcSerialization.CodecFor | undefined,
  root: string | undefined,
  maxFrames: number,
  maxLogs: number
): SuiteDetail => {
  const declared = formatLocation(node.location)
  const counts = summarize(node)
  const { logs, omittedLogs } = boundLogs(node.annotations, codecFor, maxLogs)
  const causeInfo = node.failure !== undefined ? summarizeCause(node.failure, file, root, maxFrames) : undefined
  return {
    _tag: "Suite",
    file: fileNameOf(file),
    job: file.job,
    ...(file.project === undefined ? {} : { project: file.project }),
    id: node.id,
    labels: node.labels,
    status: node.status,
    ...(declared === undefined ? {} : { declared }),
    ...(node.startedAt === undefined ? {} : { startedAt: node.startedAt }),
    ...(node.endedAt === undefined ? {} : { endedAt: node.endedAt }),
    counts: {
      passed: counts.passed,
      failed: counts.failed,
      flaky: counts.flaky,
      ignored: counts.ignored,
      skipped: counts.skipped,
      excluded: counts.excluded
    },
    ...(causeInfo === undefined ? {} : {
      error: causeInfo.error,
      ...(causeInfo.moreErrors.length === 0 ? {} : { moreErrors: causeInfo.moreErrors }),
      ...(causeInfo.frames.length === 0 ? {} : { frames: causeInfo.frames })
    }),
    logs,
    ...(omittedLogs === undefined ? {} : { omittedLogs }),
    annotations: otherAnnotations(node.annotations, builtInSuiteAnnotations)
  }
}

const showFileNode = (
  file: File<TestAnnotation.Encoded>,
  root: string | undefined,
  maxFrames: number
): FileDetail => {
  const counts = summarize(file)
  const causeInfo = file.failure !== undefined ? summarizeCause(file.failure, file, root, maxFrames) : undefined
  return {
    _tag: "File",
    file: fileNameOf(file),
    job: file.job,
    ...(file.project === undefined ? {} : { project: file.project }),
    id: file.id,
    status: file.status,
    ...(file.startedAt === undefined ? {} : { startedAt: file.startedAt }),
    ...(file.endedAt === undefined ? {} : { endedAt: file.endedAt }),
    counts: {
      passed: counts.passed,
      failed: counts.failed,
      flaky: counts.flaky,
      ignored: counts.ignored,
      skipped: counts.skipped,
      excluded: counts.excluded
    },
    ...(causeInfo === undefined ? {} : {
      error: causeInfo.error,
      ...(causeInfo.moreErrors.length === 0 ? {} : { moreErrors: causeInfo.moreErrors }),
      ...(causeInfo.frames.length === 0 ? {} : { frames: causeInfo.frames })
    })
  }
}

/**
 * Returns one test, suite, or file of a {@link Run} in full ({@link Detail}),
 * including its error, frames, every earlier attempt, logs, settings, and
 * annotations; `undefined` when nothing matches `target`.
 *
 * **Details**
 *
 * Logs are read from the telemetry the runner kept (`TestTelemetry.logs`),
 * which by default (`telemetry: "on"`) is kept for failed attempts and for
 * suites only, so a passed test shows no logs. The raw telemetry payloads are
 * not repeated under `annotations`.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const show = (
  run: Run<TestAnnotation.Encoded>,
  target: ShowTarget,
  options?: {
    readonly codecFor?: RpcSerialization.CodecFor | undefined
    readonly root?: string | undefined
    readonly maxFrames?: number | undefined
    readonly maxLogs?: number | undefined
  }
): Detail | undefined => {
  const maxFrames = options?.maxFrames ?? 50
  const maxLogs = options?.maxLogs ?? 200
  const codecFor = options?.codecFor
  const root = options?.root
  const found = findTarget(run, target)
  switch (found?._tag) {
    case undefined:
      return undefined
    case "File":
      return showFileNode(found.file, root, maxFrames)
    case "Test":
      return showTestNode(found.file, found.node, codecFor, root, maxFrames, maxLogs)
    case "Suite":
      return showSuiteNode(found.file, found.node, codecFor, root, maxFrames, maxLogs)
  }
}

type Found =
  | { readonly _tag: "File"; readonly file: File<TestAnnotation.Encoded> }
  | {
    readonly _tag: "Test"
    readonly file: File<TestAnnotation.Encoded>
    readonly node: Test<TestAnnotation.Encoded>
  }
  | {
    readonly _tag: "Suite"
    readonly file: File<TestAnnotation.Encoded>
    readonly node: Suite<TestAnnotation.Encoded>
  }

// What a target names in a run, as `show` reads it
const findTarget = (run: Run<TestAnnotation.Encoded>, target: ShowTarget): Found | undefined => {
  let files: ReadonlyArray<File<TestAnnotation.Encoded>>
  if (target.job !== undefined) {
    const found = run.files.find((file) => file.job === target.job)
    files = found === undefined ? [] : [found]
  } else if (target.file !== undefined) {
    const exact = run.files.filter((file) => fileNameOf(file) === target.file)
    files = exact.length > 0 ? exact : run.files.filter((file) => fileNameOf(file).includes(target.file!))
  } else {
    files = run.files
  }

  if (files.length === 0) return undefined

  const selector = target.id ?? target.labels
  if (selector === undefined) {
    if (target.job === undefined && target.file === undefined) return undefined
    return { _tag: "File", file: files[0] }
  }

  for (const file of files) {
    const foundTest = test(file, selector)
    if (foundTest !== undefined) return { _tag: "Test", file, node: foundTest }
    const foundSuite = suite(file, selector)
    if (foundSuite !== undefined) return { _tag: "Suite", file, node: foundSuite }
  }
  return undefined
}

/**
 * Reads the telemetry of one test, suite or file of a {@link Run}, named as
 * {@link show} names it, with `codecFor`, the codec of the run (the JSON one
 * by default); `undefined` when nothing matches `target`.
 *
 * **Details**
 *
 * - A test: what its deciding attempt recorded, or, with `attempt`, what its
 *   earlier attempt at that position recorded (`Test.attempts`, from 0).
 *   Under the default `telemetry: "on"`, only attempts that failed are kept.
 * - A suite: what it ran itself (`TestTelemetry`).
 * - A file: its spans in the trace of the run (`TestEvent.FileEnded`), kept
 *   for every file.
 *
 * Read it with the queries of `TestTelemetry`.
 *
 * @stability unstable
 * @category reading
 * @since 4.3.0
 */
export const telemetry = (
  run: Run<TestAnnotation.Encoded>,
  target: ShowTarget,
  options?: {
    readonly codecFor?: RpcSerialization.CodecFor | undefined
    readonly attempt?: number | undefined
  }
): Effect.Effect<TestTelemetry.Telemetry | undefined, Schema.SchemaError> => {
  const codecFor = options?.codecFor ?? defaultCodecFor
  const found = findTarget(run, target)
  switch (found?._tag) {
    case undefined:
      return Effect.undefined
    case "File":
      return TestTelemetry.of({ annotations: found.file.annotations ?? {} }, codecFor)
    case "Suite":
      return TestTelemetry.of(found.node, codecFor)
    case "Test": {
      if (options?.attempt === undefined) return TestTelemetry.of(found.node, codecFor)
      const attempt = found.node.attempts[options.attempt]
      return attempt === undefined ? Effect.undefined : TestTelemetry.of(attempt, codecFor)
    }
  }
}

// -----------------------------------------------------------------------------
// Reruns
// -----------------------------------------------------------------------------

/**
 * The seeds recorded by every test of a file ({@link seedOf}), keyed by test
 * id, read with `codecFor` (the JSON codec by default).
 *
 * @stability unstable
 * @category reruns
 * @since 4.3.0
 */
export const seedsOf = (
  file: File<TestAnnotation.Encoded>,
  options?: { readonly codecFor?: RpcSerialization.CodecFor | undefined }
): Record<string, number> => {
  const seeds: Record<string, number> = {}
  for (const each of tests(file)) {
    const seed = seedOf(each, options)
    if (seed !== undefined) seeds[each.id] = seed
  }
  return seeds
}

/**
 * What to run again of a file of a run ({@link reruns}): the `id`, `file`
 * and `project` of its job, the `ids` of the tests and suites to select
 * (`TestExecutor.Selection`), or none to run the whole file, and the `seeds`
 * its tests drew their values from, keyed by test id, when any recorded one.
 *
 * @stability unstable
 * @category reruns
 * @since 4.3.0
 */
export interface Rerun {
  readonly id: string
  readonly file?: string | undefined
  readonly project?: string | undefined
  readonly ids?: ReadonlyArray<string> | undefined
  readonly seeds?: Readonly<Record<string, number>> | undefined
}

/**
 * What to run again of a run, file after file, as {@link Rerun}s that
 * `TestRunner.rerunJobs` applies to the jobs of a new run.
 *
 * **Details**
 *
 * With `failedOnly: true` (the default), only what failed runs again:
 *
 * - A file that could not run to its end runs again whole.
 * - A suite that failed as a whole runs again whole, by its id, with the
 *   failed tests beneath it.
 * - Failed tests run again by their ids, with each test's recorded seed in
 *   `seeds` ({@link seedOf}, read with `codecFor`), so one file stays one
 *   job even when its tests drew different seeds.
 *
 * With `failedOnly: false`, every file of the run is returned with the seeds
 * its tests recorded ({@link seedsOf}).
 *
 * Ids are hashes of labels, so a rerun finds its tests while their labels
 * stay the same.
 *
 * @stability unstable
 * @category reruns
 * @since 4.3.0
 */
export const reruns = (
  run: Run<TestAnnotation.Encoded>,
  options?: {
    readonly failedOnly?: boolean | undefined
    readonly codecFor?: RpcSerialization.CodecFor | undefined
  }
): ReadonlyArray<Rerun> => {
  const failedOnly = options?.failedOnly ?? true
  const result: Array<Rerun> = []
  for (const file of run.files) {
    const job = {
      id: file.id,
      ...(file.file === undefined ? {} : { file: file.file }),
      ...(file.project === undefined ? {} : { project: file.project })
    }
    if (!failedOnly) {
      const seeds = seedsOf(file, options)
      result.push(Object.keys(seeds).length === 0 ? job : { ...job, seeds })
      continue
    }
    const failures = summarize(file).failures
    if (failures.length === 0) continue
    if (failures.some((failure) => failure._tag === "File")) {
      const seeds = seedsOf(file, options)
      result.push(Object.keys(seeds).length === 0 ? job : { ...job, seeds })
      continue
    }
    const suites = failures.flatMap((failure) => failure._tag === "Suite" ? [failure.suite] : [])
    const beneathTests = suites.flatMap((suite) => tests(suite))
    const beneath = new Set(beneathTests.map((test) => test.id))
    const ids: Array<string> = suites.map((suite) => suite.id)
    const seeds: Record<string, number> = {}
    for (const test of beneathTests) {
      const seed = seedOf(test, options)
      if (seed !== undefined) seeds[test.id] = seed
    }
    for (const failure of failures) {
      if (failure._tag !== "Test" || beneath.has(failure.test.id)) continue
      ids.push(failure.test.id)
      const seed = seedOf(failure.test, options)
      if (seed !== undefined) seeds[failure.test.id] = seed
    }
    result.push({
      ...job,
      ids,
      ...(Object.keys(seeds).length === 0 ? {} : { seeds })
    })
  }
  return result
}

// -----------------------------------------------------------------------------
// Serialization
// -----------------------------------------------------------------------------

const serializeNode = (
  node: Node,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<Node<TestAnnotation.Encoded>, Schema.SchemaError> => {
  switch (node._tag) {
    case "Dynamic":
      return Effect.succeed(node)
    case "Test":
      return Effect.map(
        Effect.all([
          TestAnnotation.serialize(node.annotations, codecFor),
          Effect.forEach(
            node.attempts,
            (attempt) =>
              Effect.map(TestAnnotation.serialize(attempt.annotations, codecFor), (annotations) => ({
                ...attempt,
                annotations
              }))
          )
        ]),
        ([annotations, attempts]) => ({ ...node, annotations, attempts })
      )
    case "Suite":
      return Effect.flatMap(TestAnnotation.serialize(node.annotations, codecFor), (annotations) =>
        Effect.map(
          Effect.forEach(node.children, (child) => serializeNode(child, codecFor)),
          (children) => ({ ...node, annotations, children })
        ))
  }
}

const serializeFile = (
  { root, ...file }: File,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<File<TestAnnotation.Encoded>, Schema.SchemaError> =>
  root === undefined ? Effect.succeed(file) : Effect.map(serializeNode(root, codecFor), (root) => ({ ...file, root }))

/**
 * Serializes the annotations of a run, a file or a tree with `codecFor`, the
 * codec of the transport it will cross or of the store it will be kept in,
 * as `TestEvent.serializeEvent` does for an event. What it returns is of the
 * stored form ({@link Run}, {@link File}, {@link Node}), and its annotations
 * are read with `TestAnnotation.decode` and the same codec.
 *
 * @stability unstable
 * @category serialization
 * @since 4.3.0
 */
export const serialize: {
  (self: Run, codecFor: RpcSerialization.CodecFor): Effect.Effect<Run<TestAnnotation.Encoded>, Schema.SchemaError>
  (self: File, codecFor: RpcSerialization.CodecFor): Effect.Effect<File<TestAnnotation.Encoded>, Schema.SchemaError>
  (self: Node, codecFor: RpcSerialization.CodecFor): Effect.Effect<Node<TestAnnotation.Encoded>, Schema.SchemaError>
} = (self: Run | File | Node, codecFor: RpcSerialization.CodecFor): Effect.Effect<any, Schema.SchemaError> => {
  switch (self._tag) {
    case "Run":
      return Effect.map(
        Effect.forEach(self.files, (file) => serializeFile(file, codecFor)),
        (files) => ({ ...self, files })
      )
    case "File":
      return serializeFile(self, codecFor)
    default:
      return serializeNode(self, codecFor)
  }
}
