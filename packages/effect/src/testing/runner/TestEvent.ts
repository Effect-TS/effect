/**
 * What happens while tests run, as Schemas: the events of the specs of a file
 * ({@link Event}), and of the files of a run ({@link RunEvent}). Every event has
 * a `timestamp` on the live clock.
 *
 * Events cross process boundaries as {@link PartialEvent}s, with their
 * annotations serialized ({@link serializeEvent}).
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Effect from "../../Effect.ts"
import type * as RpcSerialization from "../../rpc/RpcSerialization.ts"
import * as Schema from "../../Schema.ts"
import * as Struct from "../../Struct.ts"
import { publicSettings } from "../internal/discovery.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import * as TestFailure from "../TestFailure.ts"
import * as TestSettings from "../TestSettings.ts"
import * as TestResult from "./TestResult.ts"

/**
 * A test of the tree of a run ({@link Discovered}), as it crosses a process
 * boundary: with its annotations serialized ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const TestNode = Schema.TaggedStruct("Test", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  selected: Schema.Boolean,
  annotations: TestAnnotation.Encoded,
  settings: TestSettings.Overrides.mapFields(Struct.omit(["env"])),
  location: Schema.optional(TestFailure.Location)
})

/**
 * A test of the tree of a run ({@link Discovered}): its `id` and `labels`, as
 * its events carry them, whether the run selected it, its annotations known
 * before it runs, such as its tags, as {@link TestStarted} carries them, the
 * settings it overrides over those of its run (the options of it and its
 * suites, such as `timeout` and `retries`, excluding environment overrides),
 * and where it is declared
 * (`TestFailure.Location`), when it is known.
 *
 * **Details**
 *
 * `A` is how its annotations are held, as for {@link TestStarted}.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface TestNode<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof TestNode>, "annotations">
{
  readonly annotations: A
}

/**
 * A suite of the tree of a run ({@link Discovered}), as it crosses a process
 * boundary ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const SuiteNode = Schema.TaggedStruct("Suite", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  selected: Schema.Boolean,
  children: Schema.Array(Schema.suspend((): Schema.Codec<Node<TestAnnotation.Encoded>, unknown> => Node)),
  location: Schema.optional(TestFailure.Location)
})

/**
 * A suite of the tree of a run ({@link Discovered}): its `id` and `labels`,
 * as its events carry them, whether the run selected it, its children in
 * order, and where it is declared (`TestFailure.Location`), when it is
 * known.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface SuiteNode<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof SuiteNode>, "children">
{
  readonly children: ReadonlyArray<Node<A>>
}

/**
 * A spec of the tree of a run that is still to be made (`Test.dynamic`): its
 * `id`, the `labels` of the suites above it, whether the run makes it, which
 * it does whatever the selection, and where `Test.dynamic` was called, when
 * it is known. A later {@link Discovered} gives what was made
 * in its place, a suite or a test, with where that was declared, and names
 * it (`replaces`).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const DynamicNode = Schema.TaggedStruct("Dynamic", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  selected: Schema.Boolean,
  location: Schema.optional(TestFailure.Location)
})

/**
 * A spec of the tree of a run that is still to be made.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface DynamicNode extends Schema.Schema.Type<typeof DynamicNode> {}

/**
 * A suite, a test or a spec still to be made of the tree of a run
 * ({@link Discovered}), as it crosses a process boundary ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const Node: Schema.Codec<Node<TestAnnotation.Encoded>, unknown> = Schema.Union([
  SuiteNode,
  TestNode,
  DynamicNode
])

/**
 * A suite, a test or a spec still to be made of the tree of a run
 * ({@link Discovered}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export type Node<A = TestAnnotation.AnnotationMap> = SuiteNode<A> | TestNode<A> | DynamicNode

/**
 * The tree of suites and tests of the specs of a run, as it crosses a process
 * boundary ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const Discovered = Schema.TaggedStruct("Discovered", {
  root: Node,
  regressions: Schema.optionalKey(Schema.Literal(true)),
  replaces: Schema.optionalKey(Schema.String),
  timestamp: Schema.Number
})

/**
 * The tree of suites and tests of a run, and which of them the run selected,
 * before any of them starts.
 *
 * **Details**
 *
 * It is the first event of a run. Node ids are the ids the other events carry:
 * the id of a spec is a hash of its labels, so it stays the same when the
 * specs around it change. A spec without a label, a suite or a dynamic spec,
 * has the id of the path of its parent and its position among the children
 * of the parent without a label. Ids are those of one file. A suite or a
 * test has the `location` it is declared at (`TestFailure.Location`). A test is
 * `selected` when the selection picks it, and a suite when it picks a test
 * beneath. A spec still to be made (`Test.dynamic`) is a {@link DynamicNode}
 * until a later `Discovered` replaces it with what was made: `replaces` is the
 * id of the placeholder.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface Discovered<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof Discovered>, "root">
{
  readonly root: Node<A>
}

/**
 * A group beneath started running. `id` is its id in the tree of the run
 * ({@link Discovered}), a hash of its labels, so it is the same in every run
 * of the same spec, and when the specs around it change.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const SuiteStarted = Schema.TaggedStruct("SuiteStarted", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  timestamp: Schema.Number
})

/**
 * A group beneath started running. `id` is its id in the tree of the run
 * ({@link Discovered}), a hash of its labels, so it is the same in every run
 * of the same spec, and when the specs around it change.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface SuiteStarted extends Schema.Schema.Type<typeof SuiteStarted> {}

/**
 * A group finished running, however it ended, as it crosses a process
 * boundary: with its annotations serialized ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const SuiteEnded = Schema.TaggedStruct("SuiteEnded", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  annotations: TestAnnotation.Encoded,
  timestamp: Schema.Number
})

/**
 * A group finished running, however it ended, with what was recorded on it:
 * what the suite ran itself recorded (`TestTelemetry`), its `shared`
 * layer, its hooks, those around each test included, and what made its
 * dynamic specs.
 *
 * **Details**
 *
 * `A` is how its annotations are held, as for {@link TestStarted}.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface SuiteEnded<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof SuiteEnded>, "annotations">
{
  readonly annotations: A
}

/**
 * A suite failed as a whole, without running its tests: the specs of a run
 * define no tests (`TestFailure.NoTestsError`).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const SuiteFailed = Schema.TaggedStruct("SuiteFailed", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  cause: TestResult.FailureCause,
  timestamp: Schema.Number
})

/**
 * A suite failed as a whole, without running its tests: the specs of a run
 * define no tests (`TestFailure.NoTestsError`).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface SuiteFailed extends Schema.Schema.Type<typeof SuiteFailed> {}

/**
 * A test started running, as it crosses a process boundary: with its
 * annotations serialized ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const TestStarted = Schema.TaggedStruct("TestStarted", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  annotations: TestAnnotation.Encoded,
  timestamp: Schema.Number
})

/**
 * A test started running.
 *
 * **Details**
 *
 * `A` is how its annotations are held: an `AnnotationMap` where the test runs,
 * and `TestAnnotation.Encoded` once they crossed a process boundary
 * ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface TestStarted<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof TestStarted>, "annotations">
{
  readonly annotations: A
}

/**
 * An attempt of a test, as it crosses a process boundary: with its
 * annotations serialized ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const Attempt = Schema.Struct({
  result: TestResult.Result,
  duration: Schema.Duration,
  annotations: TestAnnotation.Encoded
})

/**
 * An attempt of a test before the one that decided its result
 * ({@link TestEnded}): its result, how long it ran in real time, and what was
 * recorded while it ran, such as its telemetry.
 *
 * **Details**
 *
 * - `result` is `Succeeded` or `Failed`, read as the result of the test is:
 *   for a test with `failing: true`, an attempt that failed is `Succeeded`
 *   and one that passed is `Failed`.
 * - `annotations` are only what the attempt recorded, not those the test was
 *   declared with, such as its tags. `A` is how they are held, as for
 *   {@link TestStarted}.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface Attempt<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof Attempt>, "annotations">
{
  readonly annotations: A
}

/**
 * A test ended, as it crosses a process boundary: with its annotations
 * serialized ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const TestEnded = Schema.TaggedStruct("TestEnded", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  result: TestResult.Result,
  duration: Schema.Duration,
  annotations: TestAnnotation.Encoded,
  attempts: Schema.Array(Attempt),
  timestamp: Schema.Number
})

/**
 * A test ended: the result of the attempt that decided it, how long that
 * attempt ran in real time, what was recorded on it (its own annotations and
 * those of the deciding attempt, such as its telemetry), and the attempts before
 * the deciding one, in order.
 *
 * **Details**
 *
 * - Each repeat has up to `retries` extra attempts to pass. A successful
 *   repeat counts toward `repeats` even if a later repeat needs a retry.
 *   `attempts` holds every attempt before the deciding one, across all
 *   repeats. A test that passed after a failed attempt is flaky
 *   (`TestReport.isFlaky`).
 * - `duration` is that of the deciding attempt, as `result` and `annotations`
 *   are; each earlier attempt has its own. A test that did not run, such as
 *   an ignored one, has the time it took to find that out.
 * - `A` is how its annotations are held, as for {@link TestStarted}.
 * - A test beneath a `beforeAll` hook or a `shared` layer that failed ends
 *   with that failure without running, so no {@link TestStarted} comes
 *   before it. What the hook or the layer logged is on its suite
 *   ({@link SuiteEnded}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface TestEnded<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof TestEnded>, "annotations" | "attempts">
{
  readonly annotations: A
  readonly attempts: ReadonlyArray<Attempt<A>>
}

/**
 * What happens while a spec runs.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export type Event<A = TestAnnotation.AnnotationMap> =
  | Discovered<A>
  | SuiteStarted
  | SuiteEnded<A>
  | SuiteFailed
  | TestStarted<A>
  | TestEnded<A>

/**
 * The schema of an event as it crosses a process boundary, with its annotations
 * serialized ({@link serializeEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const PartialEvent: Schema.Codec<PartialEvent, unknown> = Schema.Union([
  Discovered,
  SuiteStarted,
  SuiteEnded,
  SuiteFailed,
  TestStarted,
  TestEnded
])

/**
 * An event as it crosses a process boundary.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export type PartialEvent = Event<TestAnnotation.Encoded>

/**
 * Serializes the annotations of an event with `codecFor`, the codec of the
 * transport it will cross.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const serializeEvent = (
  event: Event,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<PartialEvent, Schema.SchemaError> => {
  switch (event._tag) {
    case "Discovered":
      return Effect.map(serializeNode(event.root, codecFor), (root) => ({ ...event, root }))
    case "SuiteEnded":
    case "TestStarted":
      return Effect.map(
        TestAnnotation.serialize(event.annotations, codecFor),
        (annotations) => ({ ...event, annotations })
      )
    case "TestEnded":
      if (event.attempts.length === 0) {
        return Effect.map(TestAnnotation.serialize(event.annotations, codecFor), (annotations) => ({
          ...event,
          annotations,
          attempts: []
        }))
      }
      return Effect.map(
        Effect.all([
          TestAnnotation.serialize(event.annotations, codecFor),
          serializeAttempts(event.attempts, codecFor)
        ]),
        ([annotations, attempts]) => ({ ...event, annotations, attempts })
      )
    default:
      return Effect.succeed(event)
  }
}

const serializeAttempts = (
  attempts: ReadonlyArray<Attempt>,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<Array<Attempt<TestAnnotation.Encoded>>, Schema.SchemaError> =>
  Effect.forEach(
    attempts,
    (attempt) =>
      Effect.map(TestAnnotation.serialize(attempt.annotations, codecFor), (annotations) => ({
        ...attempt,
        annotations
      }))
  )

const serializeNode = (
  node: Node,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<Node<TestAnnotation.Encoded>, Schema.SchemaError> =>
  node._tag === "Test"
    ? Effect.map(
      TestAnnotation.serialize(node.annotations, codecFor),
      (annotations) => ({ ...node, settings: publicSettings(node.settings), annotations })
    )
    : node._tag === "Dynamic"
    ? Effect.succeed(node)
    : Effect.map(
      Effect.forEach(node.children, (child) => serializeNode(child, codecFor)),
      (children) => ({ ...node, children })
    )

// -----------------------------------------------------------------------------
// Files
// -----------------------------------------------------------------------------

/**
 * A run of files started: `jobs` are what it will run, in order, before any
 * of them starts: the `id`, `file` and `project` of each (`TestRunner.Job`).
 *
 * **Details**
 *
 * - `file` is the path of the file a job comes from, as its job gives it:
 *   relative to the root of the configuration, with `/` between its
 *   segments, when `TestConfig.jobs` discovered it.
 * - The events of a file name its job by its position in `jobs` (`job`), as
 *   a run may run the same entry more than once, such as on two kinds of
 *   workers.
 * - A job may not start: when the run bails, the jobs it did not start yet
 *   never do.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const RunStarted = Schema.TaggedStruct("RunStarted", {
  jobs: Schema.Array(Schema.Struct({
    id: Schema.String,
    file: Schema.optional(Schema.String),
    project: Schema.optional(Schema.String)
  })),
  timestamp: Schema.Number
})

/**
 * A run of files started, with the jobs it will run.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface RunStarted extends Schema.Schema.Type<typeof RunStarted> {}

/**
 * A run of files ended: every file it started has ended.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const RunEnded = Schema.TaggedStruct("RunEnded", {
  timestamp: Schema.Number,
  annotations: Schema.optionalKey(TestAnnotation.Encoded)
})

/**
 * A run of files ended.
 *
 * **Details**
 *
 * `annotations`, serialized with the codec of the run, hold the root span of
 * the trace of the run (`TestTelemetry.traces`), whose spans of each file are
 * on its {@link FileEnded}.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface RunEnded extends Schema.Schema.Type<typeof RunEnded> {}

/**
 * A file started running. `job` is the position of its job in the run
 * ({@link RunStarted}), and `id`, `file` and `project` those of the job
 * (`TestRunner.Job`).
 *
 * **Details**
 *
 * `id` is what the loader loads, such as the absolute path of the file.
 * `file` is the path of the file the job comes from, as the job gives it:
 * relative to the root of the configuration, with `/` between its segments,
 * when `TestConfig.jobs` discovered it.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const FileStarted = Schema.TaggedStruct("FileStarted", {
  job: Schema.Number,
  id: Schema.String,
  file: Schema.optional(Schema.String),
  project: Schema.optional(Schema.String),
  timestamp: Schema.Number
})

/**
 * A file started running.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface FileStarted extends Schema.Schema.Type<typeof FileStarted> {}

/**
 * What a file reported while it ran, as it crossed from its worker: `event`,
 * with its annotations serialized.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const FileEvent = Schema.TaggedStruct("FileEvent", {
  job: Schema.Number,
  id: Schema.String,
  event: PartialEvent
})

/**
 * What a file reported while it ran, as it crossed from its worker.
 *
 * **Details**
 *
 * `job` is the position of its job in the run ({@link RunStarted}), and `id`
 * the id of its entry. The annotations of `event` are read with
 * `TestAnnotation.decode` and the codec of the run, the one its workers
 * serialized them with (`TestRunner.RunOptions`).
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface FileEvent extends Schema.Schema.Type<typeof FileEvent> {}

/**
 * A file could not run to its end: it could not be loaded, it timed out, or
 * its worker failed.
 *
 * **Details**
 *
 * Whatever the file reported before stays reported. Tests and suites it
 * started without ending them end first, the tests as failed because they did
 * not finish, so every start has an end.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const FileFailed = Schema.TaggedStruct("FileFailed", {
  job: Schema.Number,
  id: Schema.String,
  cause: TestResult.FailureCause,
  timestamp: Schema.Number
})

/**
 * A file could not run to its end.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface FileFailed extends Schema.Schema.Type<typeof FileFailed> {}

/**
 * A file stopped running, after it ended or failed. Every {@link FileStarted}
 * has one.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const FileEnded = Schema.TaggedStruct("FileEnded", {
  job: Schema.Number,
  id: Schema.String,
  timestamp: Schema.Number,
  annotations: Schema.optionalKey(TestAnnotation.Encoded)
})

/**
 * A file stopped running, after it ended or failed.
 *
 * **Details**
 *
 * `annotations`, serialized with the codec of the run, hold what the runner
 * did for the file (`TestTelemetry.traces`): its span in the trace of the
 * run, beneath the root span of {@link RunEnded}, with a span for each phase:
 * building the layers of its workers and loader and its snapshot store,
 * loading it, getting a worker for it (and spawning one), importing and
 * planning it on the worker, running its specs, sending the events still on
 * their way to the host, settling what they left, and
 * closing or keeping its worker.
 * `TestTelemetry.timeline` and `TestTelemetry.runFiles` read them.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export interface FileEnded extends Schema.Schema.Type<typeof FileEnded> {}

/**
 * What happens while files run, as it is stored or crosses a process
 * boundary.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export const RunEvent = Schema.Union([RunStarted, FileStarted, FileEvent, FileFailed, FileEnded, RunEnded])

/**
 * What happens while files run: the run starts, each file starts, reports
 * the events of its specs, may fail, and ends, and the run ends.
 *
 * @stability unstable
 * @category events
 * @since 4.3.0
 */
export type RunEvent = RunStarted | FileStarted | FileEvent | FileFailed | FileEnded | RunEnded
