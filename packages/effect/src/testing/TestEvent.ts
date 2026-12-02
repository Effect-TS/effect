/**
 * What happens while tests run, at two levels: the specs of a file
 * ({@link Event}), and the files of a run ({@link RunEvent}).
 *
 * **Details**
 *
 * - Every event has a `timestamp`: when it happened, in milliseconds since
 *   the epoch, on the live clock of the process that reported it, whatever
 *   clock the tests run with. A {@link FileEvent} keeps the timestamp of the
 *   event it carries.
 * - `TestExecutor` reports {@link Event}s as it runs specs, starting with
 *   the tree of their suites and tests ({@link Discovered}).
 * - `TestRunner` reports {@link RunEvent}s as it runs files on workers: the
 *   run starts with the jobs it will run ({@link RunStarted}), each file
 *   starts, reports the events of its specs as they crossed from its worker
 *   ({@link FileEvent}), may fail ({@link FileFailed}), and ends, and the run
 *   ends ({@link RunEnded}).
 * - An event holds its annotations as an `AnnotationMap` where it happened,
 *   and crosses a process boundary as a {@link PartialEvent}, its annotations
 *   serialized with the codec of the transport ({@link serializeEvent}), as
 *   cluster carries a request payload.
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Effect from "../Effect.ts"
import type * as RpcSerialization from "../rpc/RpcSerialization.ts"
import * as Schema from "../Schema.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestResult from "./TestResult.ts"

/**
 * A test of the tree of a run ({@link Discovered}), as it crosses a process
 * boundary: with its annotations serialized ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const TestNode = Schema.TaggedStruct("Test", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  selected: Schema.Boolean,
  annotations: TestAnnotation.Encoded
})

/**
 * A test of the tree of a run ({@link Discovered}): its `id` and `labels`, as
 * its events carry them, whether the run selected it, and its annotations
 * known before it runs, such as its tags, as {@link TestStarted} carries them.
 *
 * **Details**
 *
 * `A` is how its annotations are held, as for {@link TestStarted}.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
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
 * @since 4.1.8
 */
export const SuiteNode = Schema.TaggedStruct("Suite", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  selected: Schema.Boolean,
  dynamic: Schema.optional(Schema.Boolean),
  children: Schema.Array(Schema.suspend((): Schema.Codec<Node<TestAnnotation.Encoded>> => Node))
})

/**
 * A suite of the tree of a run ({@link Discovered}): its `id` and `labels`,
 * as its events carry them, whether the run selected it, and its children in
 * order.
 *
 * **Details**
 *
 * A suite is `dynamic` while its children are still to be made
 * (`Test.dynamic`): it has none, and is `selected` when the selection could
 * pick a test it makes. A later {@link Discovered} gives it with its children.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export interface SuiteNode<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof SuiteNode>, "children">
{
  readonly children: ReadonlyArray<Node<A>>
}

/**
 * A suite or a test of the tree of a run ({@link Discovered}), as it crosses a
 * process boundary ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const Node: Schema.Codec<Node<TestAnnotation.Encoded>> = Schema.Union([SuiteNode, TestNode])

/**
 * A suite or a test of the tree of a run ({@link Discovered}).
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type Node<A = TestAnnotation.AnnotationMap> = SuiteNode<A> | TestNode<A>

/**
 * The tree of suites and tests of the specs of a run, as it crosses a process
 * boundary ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const Discovered = Schema.TaggedStruct("Discovered", {
  root: Node,
  timestamp: Schema.Number
})

/**
 * The tree of suites and tests of the specs of a run, and which of them the
 * run selected (`TestExecutor.Selection`), before any of them starts.
 *
 * **Details**
 *
 * - It is the first event of a run, so a view can show every test from the
 *   start. `root` is the group of a file's specs, or the spec a run was given.
 * - A dynamic suite (`Test.dynamic`) is discovered without children
 *   ({@link SuiteNode}). When the run reaches it and it makes them, another
 *   `Discovered` follows, whose `root` replaces the node of the same `id`.
 * - Each node has the `id` and `labels` its events carry: ids are positions
 *   in the whole spec.
 * - A test is `selected` when the selection picks it, and a suite when it
 *   picks a test beneath. Nothing that is not selected starts.
 * - A selected test may not start: when setup above it fails, it ends without
 *   starting, and when the run bails or is interrupted before reaching it, it
 *   neither starts nor ends.
 * - `A` is how the annotations of its tests are held, as for
 *   {@link TestStarted}.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export interface Discovered<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof Discovered>, "root">
{
  readonly root: Node<A>
}

/**
 * A group beneath started running. `id` is the position of the group in the
 * spec, as the indices of the children leading to it, so it is the same in
 * every run of the same spec.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const SuiteStarted = Schema.TaggedStruct("SuiteStarted", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  timestamp: Schema.Number
})

/**
 * A group beneath started running. `id` is the position of the group in the
 * spec, as the indices of the children leading to it, so it is the same in
 * every run of the same spec.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export interface SuiteStarted extends Schema.Schema.Type<typeof SuiteStarted> {}

/**
 * A group finished running, however it ended.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const SuiteEnded = Schema.TaggedStruct("SuiteEnded", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  timestamp: Schema.Number
})

/**
 * A group finished running, however it ended.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export interface SuiteEnded extends Schema.Schema.Type<typeof SuiteEnded> {}

/**
 * A suite failed as a whole, without running its tests: the specs of a run
 * define no tests (`TestExecutor.NoTestsError`).
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const SuiteFailed = Schema.TaggedStruct("SuiteFailed", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  cause: TestResult.FailureCause,
  timestamp: Schema.Number
})

/**
 * A suite failed as a whole, without running its tests: the specs of a run
 * define no tests (`TestExecutor.NoTestsError`).
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export interface SuiteFailed extends Schema.Schema.Type<typeof SuiteFailed> {}

/**
 * A test started running, as it crosses a process boundary: with its
 * annotations serialized ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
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
 * @since 4.1.8
 */
export interface TestStarted<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof TestStarted>, "annotations">
{
  readonly annotations: A
}

/**
 * A test ended, as it crosses a process boundary: with its annotations
 * serialized ({@link PartialEvent}).
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const TestEnded = Schema.TaggedStruct("TestEnded", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  result: TestResult.Result,
  duration: Schema.Duration,
  annotations: TestAnnotation.Encoded,
  timestamp: Schema.Number
})

/**
 * A test ended, with its result, how long it ran in real time, and what was
 * recorded on it: its own annotations, those of the run that decided its
 * result (such as its output), and how often it was retried and repeated.
 *
 * **Details**
 *
 * - `A` is how its annotations are held, as for {@link TestStarted}.
 * - A test whose setup failed ends with that failure without running, so no
 *   {@link TestStarted} comes before it.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export interface TestEnded<out A = TestAnnotation.AnnotationMap>
  extends Omit<Schema.Schema.Type<typeof TestEnded>, "annotations">
{
  readonly annotations: A
}

/**
 * What happens while a spec runs.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type Event<A = TestAnnotation.AnnotationMap> =
  | Discovered<A>
  | SuiteStarted
  | SuiteEnded
  | SuiteFailed
  | TestStarted<A>
  | TestEnded<A>

/**
 * The schema of an event as it crosses a process boundary: its annotations
 * serialized ({@link serializeEvent}), as cluster's `Envelope.PartialRequest`
 * carries a request payload.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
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
 * @since 4.1.8
 */
export type PartialEvent = Event<TestAnnotation.Encoded>

/**
 * Serializes the annotations of an event with `codecFor`, the codec of the
 * transport it will cross (`TestAnnotation.serialize`), as cluster serializes
 * a request (`Message.serialize`).
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const serializeEvent = (
  event: Event,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<PartialEvent, Schema.SchemaError> => {
  switch (event._tag) {
    case "Discovered":
      return Effect.map(serializeNode(event.root, codecFor), (root) => ({ ...event, root }))
    case "TestStarted":
    case "TestEnded":
      return Effect.map(
        TestAnnotation.serialize(event.annotations, codecFor),
        (annotations) => ({ ...event, annotations })
      )
    default:
      return Effect.succeed(event)
  }
}

const serializeNode = (
  node: Node,
  codecFor: RpcSerialization.CodecFor
): Effect.Effect<Node<TestAnnotation.Encoded>, Schema.SchemaError> =>
  node._tag === "Test"
    ? Effect.map(TestAnnotation.serialize(node.annotations, codecFor), (annotations) => ({ ...node, annotations }))
    : Effect.map(
      Effect.forEach(node.children, (child) => serializeNode(child, codecFor)),
      (children) => ({ ...node, children })
    )

// -----------------------------------------------------------------------------
// Files
// -----------------------------------------------------------------------------

/**
 * A run of files started: `jobs` are what it will run, in order, before any
 * of them starts: the entry of each (`TestDiscovery.Entry`), with its
 * project.
 *
 * **Details**
 *
 * - The events of a file name its job by its position in `jobs` (`job`), as
 *   a run may run the same entry more than once, such as on two kinds of
 *   workers.
 * - A job may not start: when the run bails, the jobs it did not start yet
 *   never do.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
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
 * @since 4.1.8
 */
export interface RunStarted extends Schema.Schema.Type<typeof RunStarted> {}

/**
 * A run of files ended: every file it started has ended.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const RunEnded = Schema.TaggedStruct("RunEnded", { timestamp: Schema.Number })

/**
 * A run of files ended.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export interface RunEnded extends Schema.Schema.Type<typeof RunEnded> {}

/**
 * A file started running. `job` is the position of its job in the run
 * ({@link RunStarted}), and `id` and `file` its entry
 * (`TestDiscovery.Entry`).
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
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
 * @since 4.1.8
 */
export interface FileStarted extends Schema.Schema.Type<typeof FileStarted> {}

/**
 * What a file reported while it ran, as it crossed from the worker running it:
 * `event` with its annotations serialized, and `codecFor`, the codec of the
 * transport it crossed, which reads them (`TestAnnotation.decode`), as cluster
 * keeps the codec of an incoming request (`IncomingRequest.codecFor`).
 *
 * **Details**
 *
 * - `job` is the position of its job in the run ({@link RunStarted}), and
 *   `id` the id of its entry. Ids in `event` are positions in the file, so
 *   `job` and an id in `event` together name a suite or a test.
 * - It is the one event of a run without a schema: `codecFor` is a function.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export interface FileEvent {
  readonly _tag: "FileEvent"
  readonly job: number
  readonly id: string
  readonly event: PartialEvent
  readonly codecFor: RpcSerialization.CodecFor
}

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
 * @since 4.1.8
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
 * @since 4.1.8
 */
export interface FileFailed extends Schema.Schema.Type<typeof FileFailed> {}

/**
 * A file stopped running, after it ended or failed. Every {@link FileStarted}
 * has one.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const FileEnded = Schema.TaggedStruct("FileEnded", {
  job: Schema.Number,
  id: Schema.String,
  timestamp: Schema.Number
})

/**
 * A file stopped running, after it ended or failed.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export interface FileEnded extends Schema.Schema.Type<typeof FileEnded> {}

/**
 * What happens while files run: the run starts, each file starts, reports
 * the events of its specs, may fail, and ends, and the run ends.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type RunEvent = RunStarted | FileStarted | FileEvent | FileFailed | FileEnded | RunEnded
