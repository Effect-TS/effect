/**
 * How a test ends: it passed ({@link Succeeded}), was ignored
 * ({@link Ignored}), or failed with a cause ({@link Failure}), with the
 * annotations recorded on it.
 *
 * **Details**
 *
 * A result holds its annotations as an `AnnotationMap` where the test ran,
 * and as `TestAnnotation.Encoded` once it crossed a process boundary
 * ({@link PartialResult}), as cluster carries a request payload.
 *
 * @stability unstable
 * @since 4.1.8
 */
import type * as Cause from "../Cause.ts"
import * as Schema from "../Schema.ts"
import * as TestAnnotation from "./TestAnnotation.ts"

/**
 * The schema of the cause a test, suite or file fails with, as it crosses
 * process boundaries.
 *
 * **Details**
 *
 * Errors and defects alike are `Schema.Defect`s, with their stack: an `Error`
 * keeps its name, message, stack and `cause`, and any other value crosses as
 * JSON, or as formatted text when it is not JSON.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const FailureCause = Schema.Cause(Schema.Defect({ includeStack: true }), Schema.Defect({ includeStack: true }))

/**
 * The test passed.
 *
 * **Details**
 *
 * `A` is how its annotations are held: an `AnnotationMap` where the test ran,
 * and `TestAnnotation.Encoded` once they crossed a process boundary
 * ({@link PartialResult}).
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export interface Succeeded<out A = TestAnnotation.AnnotationMap> {
  readonly _tag: "Succeeded"
  readonly annotations: A
}

/**
 * The test was not run (`Test.ignore`). An ignored test is a success.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export interface Ignored<out A = TestAnnotation.AnnotationMap> {
  readonly _tag: "Ignored"
  readonly annotations: A
}

/**
 * How a test succeeds.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export type Success<A = TestAnnotation.AnnotationMap> = Succeeded<A> | Ignored<A>

/**
 * How a test fails: with `cause`, whether it failed, died, threw, timed out or
 * was interrupted.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export interface Failure<out A = TestAnnotation.AnnotationMap> {
  readonly _tag: "Failed"
  readonly cause: Cause.Cause<unknown>
  readonly annotations: A
}

/**
 * The schema of a result as it crosses a process boundary: its annotations
 * serialized (`TestAnnotation.serialize`), as cluster's `Envelope.PartialRequest`
 * carries a request payload.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const PartialResult: Schema.Codec<Success<TestAnnotation.Encoded> | Failure<TestAnnotation.Encoded>, unknown> =
  Schema.Union([
    Schema.TaggedStruct("Succeeded", { annotations: TestAnnotation.Encoded }),
    Schema.TaggedStruct("Ignored", { annotations: TestAnnotation.Encoded }),
    Schema.TaggedStruct("Failed", { cause: FailureCause, annotations: TestAnnotation.Encoded })
  ])

/**
 * A result as it crosses a process boundary.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export type PartialResult = Success<TestAnnotation.Encoded> | Failure<TestAnnotation.Encoded>

/**
 * Creates a {@link Succeeded} result.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const succeeded = (annotations: TestAnnotation.AnnotationMap = TestAnnotation.empty): Succeeded => ({
  _tag: "Succeeded",
  annotations
})

/**
 * Creates an {@link Ignored} result.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const ignored = (annotations: TestAnnotation.AnnotationMap = TestAnnotation.empty): Ignored => ({
  _tag: "Ignored",
  annotations
})

/**
 * Creates a {@link Failure}.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const failed = (
  cause: Cause.Cause<unknown>,
  annotations: TestAnnotation.AnnotationMap = TestAnnotation.empty
): Failure => ({ _tag: "Failed", cause, annotations })
