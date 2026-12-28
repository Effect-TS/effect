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
 * @since 4.3.0
 */
import type * as Cause from "../../Cause.ts"
import * as Predicate from "../../Predicate.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaTransformation from "../../SchemaTransformation.ts"
import { failureFields } from "../internal/inspection.ts"
import * as TestFailure from "../TestFailure.ts"
import * as TestProperty from "../TestProperty.ts"

const Defect = Schema.Defect({ includeStack: true })

const Known = Schema.Union([
  TestFailure.AssertionError,
  TestFailure.TimeoutError,
  TestFailure.WorkerStartupError,
  TestFailure.NoTestsError,
  TestFailure.InvalidSpecError,
  TestFailure.UnexpectedPassError,
  TestFailure.IncompleteError,
  TestFailure.LeakError,
  TestProperty.CheckError
])

const isKnown = Schema.is(Known)

// An assertion error of another library as a `TestFailure.AssertionError`,
// with what it compared, unless it says not to show that (`showDiff`)
const toAssertionError = (error: unknown): TestFailure.AssertionError | undefined => {
  if (!Predicate.isError(error)) return undefined
  const fields = failureFields(error)
  if (!fields.assertion) return undefined
  return new TestFailure.AssertionError({
    message: fields.message ?? "Assertion failed",
    ...(fields.actual !== undefined ? { actual: fields.actual } : {}),
    ...(fields.expected !== undefined ? { expected: fields.expected } : {}),
    ...(fields.operator !== undefined ? { operator: fields.operator } : {}),
    ...(fields.stack !== undefined ? { stack: fields.stack } : {}),
    ...(fields.cause !== undefined ? { cause: fields.cause } : {})
  })
}

// An error or defect of a cause: the errors of `TestFailure` and
// `TestProperty` cross as themselves, assertion errors of other libraries as
// `TestFailure.AssertionError`, and anything else as a `Schema.Defect`
const FailureError = Schema.Union([
  Schema.TaggedStruct("Known", { error: Known }),
  Schema.TaggedStruct("Unknown", { error: Defect })
]).pipe(
  Schema.decodeTo(
    Schema.Unknown,
    SchemaTransformation.transform({
      decode: (wire): unknown => wire.error,
      encode: (error) => {
        if (isKnown(error)) return { _tag: "Known" as const, error }
        const assertion = toAssertionError(error)
        return assertion === undefined
          ? { _tag: "Unknown" as const, error }
          : { _tag: "Known" as const, error: assertion }
      }
    })
  )
)

/**
 * The schema of the cause a test, suite or file fails with, as it crosses
 * process boundaries.
 *
 * **Details**
 *
 * In the process it failed in, a cause is kept as it is. Across a process
 * boundary:
 *
 * - The errors of `TestFailure` and a `TestProperty.CheckError` arrive as
 *   instances of their classes.
 * - Assertion errors of other libraries, with the name `AssertionError` or the
 *   code `ERR_ASSERTION`, arrive as a `TestFailure.AssertionError`, with what
 *   they compared, their message and their stack.
 * - Any other error keeps its name, message, stack and `cause`, and any other
 *   value crosses as JSON, or as formatted text when it is not JSON
 *   (`Schema.Defect`).
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export const FailureCause = Schema.Cause(FailureError, FailureError)

/**
 * The test passed.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export const Succeeded = Schema.TaggedStruct("Succeeded", {})

/**
 * The test passed.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export interface Succeeded extends Schema.Schema.Type<typeof Succeeded> {}

/**
 * The test was not run (its `ignore` option). An ignored test is a success.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export const Ignored = Schema.TaggedStruct("Ignored", {})

/**
 * The test was not run (its `ignore` option). An ignored test is a success.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export interface Ignored extends Schema.Schema.Type<typeof Ignored> {}

/**
 * How a test succeeds.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export const Success = Schema.Union([Succeeded, Ignored])

/**
 * How a test succeeds.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export type Success = typeof Success.Type

/**
 * How a test fails: with `cause`, whether it failed, died, threw, timed out or
 * was interrupted.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export const Failure = Schema.TaggedStruct("Failed", { cause: FailureCause })

/**
 * How a test fails.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export interface Failure extends Schema.Schema.Type<typeof Failure> {}

/**
 * How a test ends.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export const Result = Schema.Union([Succeeded, Ignored, Failure])

/**
 * How a test ends.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export type Result = typeof Result.Type

/**
 * A {@link Succeeded} result.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export const succeeded: Succeeded = { _tag: "Succeeded" }

/**
 * An {@link Ignored} result.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export const ignored: Ignored = { _tag: "Ignored" }

/**
 * Creates a {@link Failure}.
 *
 * @stability unstable
 * @category results
 * @since 4.3.0
 */
export const failed = (cause: Cause.Cause<unknown>): Failure => ({ _tag: "Failed", cause })
