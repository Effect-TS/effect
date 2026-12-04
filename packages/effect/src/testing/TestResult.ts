/**
 * How a test ends: it passed ({@link Succeeded}), was ignored
 * ({@link Ignored}), or failed with a cause ({@link Failure}).
 *
 * **Details**
 *
 * Results are Schemas, so they cross process boundaries as they are. What was
 * recorded on a test travels beside its result, on its `TestEvent.TestEnded`.
 *
 * @stability unstable
 * @since 4.1.8
 */
import type * as Cause from "../Cause.ts"
import * as Schema from "../Schema.ts"
import * as TestFailure from "./TestFailure.ts"

/**
 * The schema of the cause a test, suite or file fails with, as it crosses
 * process boundaries.
 *
 * **Details**
 *
 * Errors and defects alike are structured `TestFailure.TestFailure` values,
 * while `Fail`, `Die`, and `Interrupt` reason structure is preserved.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const FailureCause = Schema.Cause(TestFailure.TestFailure, TestFailure.TestFailure)

/**
 * The test passed.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const Succeeded = Schema.TaggedStruct("Succeeded", {})

/**
 * The test passed.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export interface Succeeded extends Schema.Schema.Type<typeof Succeeded> {}

/**
 * The test was not run (its `ignore` option). An ignored test is a success.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const Ignored = Schema.TaggedStruct("Ignored", {})

/**
 * The test was not run (its `ignore` option). An ignored test is a success.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export interface Ignored extends Schema.Schema.Type<typeof Ignored> {}

/**
 * How a test succeeds.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const Success = Schema.Union([Succeeded, Ignored])

/**
 * How a test succeeds.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export type Success = typeof Success.Type

/**
 * How a test fails: with `cause`, whether it failed, died, threw, timed out or
 * was interrupted.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const Failure = Schema.TaggedStruct("Failed", { cause: FailureCause })

/**
 * How a test fails.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export interface Failure extends Schema.Schema.Type<typeof Failure> {}

/**
 * How a test ends.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const Result = Schema.Union([Succeeded, Ignored, Failure])

/**
 * How a test ends.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export type Result = typeof Result.Type

/**
 * A {@link Succeeded} result.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const succeeded: Succeeded = { _tag: "Succeeded" }

/**
 * An {@link Ignored} result.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const ignored: Ignored = { _tag: "Ignored" }

/**
 * Creates a {@link Failure} from a structured failure cause.
 *
 * @stability unstable
 * @category results
 * @since 4.1.8
 */
export const failed = (cause: Cause.Cause<TestFailure.TestFailure>): Failure => ({ _tag: "Failed", cause })
