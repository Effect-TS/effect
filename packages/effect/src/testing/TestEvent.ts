/**
 * What happens while specs run: suites and tests starting and ending, with
 * their results, and the {@link Summary} they add up to.
 *
 * **Details**
 *
 * - `TestExecutor` reports {@link Event}s as it runs specs.
 * - An event holds its annotations as an `AnnotationMap` where it happened,
 *   and crosses a process boundary as a {@link PartialEvent}, its annotations
 *   serialized with the codec of the transport ({@link serializeEvent}), as
 *   cluster carries a request payload.
 *
 * @stability unstable
 * @since 4.1.8
 */
import type * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import type * as RpcSerialization from "../rpc/RpcSerialization.ts"
import * as Schema from "../Schema.ts"
import * as TestAnnotation from "./TestAnnotation.ts"
import * as TestResult from "./TestResult.ts"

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
  labels: Schema.Array(Schema.String)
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
export type SuiteStarted = typeof SuiteStarted.Type

/**
 * A group finished running, however it ended.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const SuiteEnded = Schema.TaggedStruct("SuiteEnded", {
  id: Schema.String,
  labels: Schema.Array(Schema.String)
})

/**
 * A group finished running, however it ended.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type SuiteEnded = typeof SuiteEnded.Type

/**
 * A dynamic suite could not produce its tests, because producing them failed
 * or because setup above it failed.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export const SuiteFailed = Schema.TaggedStruct("SuiteFailed", {
  id: Schema.String,
  labels: Schema.Array(Schema.String),
  cause: TestResult.FailureCause
})

/**
 * A dynamic suite could not produce its tests, because producing them failed
 * or because setup above it failed.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type SuiteFailed = typeof SuiteFailed.Type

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
export interface TestStarted<out A = TestAnnotation.AnnotationMap> {
  readonly _tag: "TestStarted"
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly annotations: A
}

/**
 * A test ended, with its result and how long it ran in real time.
 *
 * **Details**
 *
 * A test whose setup failed ends with that failure without running, so no
 * {@link TestStarted} comes before it.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export interface TestEnded<out A = TestAnnotation.AnnotationMap> {
  readonly _tag: "TestEnded"
  readonly id: string
  readonly labels: ReadonlyArray<string>
  readonly result: TestResult.Success<A> | TestResult.Failure<A>
  readonly duration: Duration.Duration
}

/**
 * What happens while a spec runs.
 *
 * @stability unstable
 * @category events
 * @since 4.1.8
 */
export type Event<A = TestAnnotation.AnnotationMap> =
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
  SuiteStarted,
  SuiteEnded,
  SuiteFailed,
  Schema.TaggedStruct("TestStarted", {
    id: Schema.String,
    labels: Schema.Array(Schema.String),
    annotations: TestAnnotation.Encoded
  }),
  Schema.TaggedStruct("TestEnded", {
    id: Schema.String,
    labels: Schema.Array(Schema.String),
    result: TestResult.PartialResult,
    duration: Schema.Duration
  })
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
    case "TestStarted":
      return Effect.map(TestAnnotation.serialize(event.annotations, codecFor), (annotations) => ({
        ...event,
        annotations
      }))
    case "TestEnded":
      return Effect.map(TestAnnotation.serialize(event.result.annotations, codecFor), (annotations) => ({
        ...event,
        result: { ...event.result, annotations }
      }))
    default:
      return Effect.succeed(event)
  }
}

/**
 * The outcome of a run: how many tests passed and were ignored, how many tests
 * and suites failed, and every failed test and suite.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export interface Summary<out A = TestAnnotation.AnnotationMap> {
  readonly passed: number
  readonly failed: number
  readonly ignored: number
  readonly failures: ReadonlyArray<TestEnded<A> | SuiteFailed>
}

/**
 * The summary of a run in which nothing has happened yet.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const emptySummary: Summary<never> = { passed: 0, failed: 0, ignored: 0, failures: [] }

/**
 * Adds an event to a summary. Folding the events of a run, in any order,
 * gives the summary `TestExecutor.run` returns.
 *
 * @stability unstable
 * @category running
 * @since 4.1.8
 */
export const summarize = <A>(summary: Summary<A>, event: Event<A>): Summary<A> => {
  if (event._tag === "SuiteFailed") {
    return { ...summary, failed: summary.failed + 1, failures: [...summary.failures, event] }
  }
  if (event._tag !== "TestEnded") return summary
  switch (event.result._tag) {
    case "Succeeded":
      return { ...summary, passed: summary.passed + 1 }
    case "Ignored":
      return { ...summary, ignored: summary.ignored + 1 }
    case "Failed":
      return { ...summary, failed: summary.failed + 1, failures: [...summary.failures, event] }
  }
}
