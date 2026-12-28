/**
 * The errors the runner fails tests, suites and files with: an assertion that
 * does not hold ({@link AssertionError}), a timeout ({@link TimeoutError}),
 * specs that define no tests ({@link NoTestsError}), specs that break a rule
 * ({@link InvalidSpecError}), a test expected to fail that passed
 * ({@link UnexpectedPassError}), a test its file did not let finish
 * ({@link IncompleteError}), a file that left resources open or fibers
 * running when the run asks for none ({@link LeakError}).
 *
 * **Details**
 *
 * Each is a Schema error class: it is yielded or thrown as it is, and crosses
 * process boundaries as an instance of its class, in a `TestResult.FailureCause`.
 * A {@link Location} says where something is in source, such as where a
 * suite or a test is declared.
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Duration from "../Duration.ts"
import * as Schema from "../Schema.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"
import { diagnostic } from "./internal/inspection.ts"
import * as InternalLeaks from "./internal/leaks.ts"
import * as TestAnnotation from "./TestAnnotation.ts"

const Defect = Schema.Defect({ includeStack: true })

/**
 * Schema for a value an error holds: in the process it failed in, the value
 * itself, and across a process boundary, a bounded JSON diagnostic
 * that omits accessor values and redacts sensitive data.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const Value = Schema.Json.pipe(
  Schema.decodeTo(
    Schema.Unknown,
    SchemaTransformation.transform({
      decode: (json): unknown => json,
      encode: diagnostic
    })
  )
)

/**
 * Schema for where something is in source: a `file`, and a `line` and
 * `column` in it, both counted from 1.
 *
 * **Details**
 *
 * A suite and a test carry the location they are declared at (`TestEvent.Node`,
 * `TestReport.Node`): the first frame of the stack of the declaration in the
 * file they come from (`TestExecutor.FileOptions`), or, when that file is
 * not known or not on the stack, the first frame outside `effect/testing`.
 * In a run of files (`TestRunner`), a location in the file of a job has the
 * job's `file`, as the file has; anywhere else `file` is the absolute path
 * the runtime gives, a `file:` URL as a path.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const Location = Schema.Struct({
  file: Schema.String,
  line: Schema.Number,
  column: Schema.Number
})

/**
 * Where something is in source: a `file`, and a `line` and `column` in it,
 * both counted from 1.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Location extends Schema.Schema.Type<typeof Location> {}

/**
 * An assertion does not hold.
 *
 * **Details**
 *
 * `actual` and `expected` are the values it compared, when it compared two,
 * and `operator` names how. `stack` is where it was raised, kept across
 * process boundaries. Assertion errors of other libraries, with the name
 * `AssertionError` or the code `ERR_ASSERTION`, cross process boundaries as
 * this class (`TestResult.FailureCause`).
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class AssertionError extends Schema.TaggedError<AssertionError>(
  "effect/testing/TestFailure/AssertionError"
)("AssertionError", {
  message: Schema.String,
  actual: Schema.optionalKey(Value),
  expected: Schema.optionalKey(Value),
  operator: Schema.optionalKey(Schema.String),
  stack: Schema.optionalKey(Schema.String),
  cause: Schema.optional(Defect)
}) {}

/**
 * Schema for what a {@link TimeoutError} ended: a test, the setup or cleanup
 * of a suite, a hook or a dynamic spec, or a whole file.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const TimeoutPhase = Schema.Literals(["test", "setup", "cleanup", "file"])

/**
 * What a {@link TimeoutError} ended.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type TimeoutPhase = typeof TimeoutPhase.Type

const during = {
  test: "",
  setup: " while setting up",
  cleanup: " while cleaning up",
  file: " by the file"
} as const

/**
 * Something took longer than its `timeout`, while in `phase`.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class TimeoutError extends Schema.TaggedError<TimeoutError>(
  "effect/testing/TestFailure/TimeoutError"
)("TimeoutError", {
  timeout: Schema.Duration,
  phase: TimeoutPhase,
  unsettled: Schema.optional(Schema.Boolean)
}) {
  override get message(): string {
    return `Timeout of ${Duration.format(this.timeout)} exceeded${during[this.phase]}${
      this.unsettled ? " (work still running after interruption)" : ""
    }`
  }
}

/**
 * Specs define no tests, such as a test file that exports none
 * (`TestExecutor.RunOptions`, `failOnNoTests`).
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class NoTestsError extends Schema.TaggedError<NoTestsError>(
  "effect/testing/TestFailure/NoTestsError"
)("NoTestsError", {}) {
  override get message(): string {
    return "no tests are defined"
  }
}

/**
 * Schema for the rule an {@link InvalidSpecError} breaks.
 *
 * @stability unstable
 * @category schemas
 * @since 4.3.0
 */
export const InvalidSpecRule = Schema.Literals(["DuplicateLabel", "IdCollision"])

/**
 * The rule an {@link InvalidSpecError} breaks: two specs side by side with the
 * same label (`DuplicateLabel`), or two specs of a file whose ids, hashes of
 * their labels, are the same (`IdCollision`).
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type InvalidSpecRule = typeof InvalidSpecRule.Type

/**
 * Specs break a rule a run relies on, so they cannot run (`rule`).
 *
 * **Details**
 *
 * The labels of the specs of a suite must differ, whatever their kind: a
 * test's labels are what identifies it across runs. A suite without a label
 * adds none, so its specs are side by side with its siblings. Building a
 * suite with a repeated label throws this error; a dynamic spec that makes one
 * fails the suite it is in.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class InvalidSpecError extends Schema.TaggedError<InvalidSpecError>(
  "effect/testing/TestFailure/InvalidSpecError"
)("InvalidSpecError", {
  rule: InvalidSpecRule,
  message: Schema.String
}) {}

/**
 * A test expected to fail (its `failing` option) passed.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class UnexpectedPassError extends Schema.TaggedError<UnexpectedPassError>(
  "effect/testing/TestFailure/UnexpectedPassError"
)("UnexpectedPassError", {}) {
  override get message(): string {
    return "Expected the test to fail, but it passed"
  }
}

/**
 * A test started but did not finish, because its file failed first.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class IncompleteError extends Schema.TaggedError<IncompleteError>(
  "effect/testing/TestFailure/IncompleteError"
)("IncompleteError", {}) {
  override get message(): string {
    return "did not finish: its file failed"
  }
}

/**
 * A file left resources open or fibers running when it ended, and its run
 * fails files for that (`TestExecutor.RunOptions`, `failOnLeaks`). Its root
 * suite fails with it.
 *
 * **Details**
 *
 * `resources` and `fibers` are what was left, as `TestAnnotation.leaks`
 * records them: the types of the resources, as the worker's platform names
 * them (`TestRpc.ActiveResources`), and the fibers still alive.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class LeakError extends Schema.TaggedError<LeakError>(
  "effect/testing/TestFailure/LeakError"
)("LeakError", TestAnnotation.Leaks.fields) {
  override get message(): string {
    return `left open when its file ended: ${InternalLeaks.describe(this)}`
  }
}

/**
 * The worker could not import or acquire an environment or setup Layer.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class WorkerStartupError extends Schema.TaggedError<WorkerStartupError>(
  "effect/testing/TestFailure/WorkerStartupError"
)("WorkerStartupError", {
  phase: Schema.Literals(["environment", "setup"]),
  specifier: Schema.String,
  detail: Schema.String
}) {
  override get message(): string {
    return `Worker ${this.phase} ${this.specifier} failed to start: ${this.detail}`
  }
}
