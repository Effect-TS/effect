/**
 * A logger for tests: it keeps what a test logs, instead of writing it out,
 * as ZIO's `ZTestLogger` does.
 *
 * **Details**
 *
 * {@link layer} replaces the loggers of what it is provided to with one that
 * keeps every log as a `TestAnnotation.OutputEntry`. A test reads them with
 * {@link entries}, and each is also recorded on the test as
 * `TestAnnotation.output` ({@link TestAnnotation.record}), so the runner
 * reports them with its result. Every test gets one of its own
 * (`Test.testServices`), and so does setup (`Test.setupServices`).
 *
 * **Example** (Checking what a test logged)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestLogger } from "effect/testing"
 *
 * const spec = Test.test("logs a greeting", function*() {
 *   yield* Effect.logInfo("hello")
 *   const [entry] = yield* TestLogger.entries
 *   if (entry.message !== "hello") throw new Error(entry.message)
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as TestOutput from "../internal/testOutput.ts"
import * as Layer from "../Layer.ts"
import * as Logger from "../Logger.ts"
import * as TestAnnotation from "./TestAnnotation.ts"

/**
 * The logs kept by the {@link layer} of the test running.
 *
 * @stability unstable
 * @category services
 * @since 4.1.8
 */
export class TestLogger extends Context.Service<TestLogger, {
  readonly entries: Effect.Effect<ReadonlyArray<TestAnnotation.OutputEntry>>
}>()("effect/testing/TestLogger") {}

/**
 * Replaces the loggers of what it is provided to with one that keeps every
 * log, recording each on the test running as `TestAnnotation.output`.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layer: Layer.Layer<TestLogger> = Layer.effectContext(Effect.gen(function*() {
  const recorder = yield* Effect.service(TestAnnotation.CurrentRecorder)
  const kept: Array<TestAnnotation.OutputEntry> = []
  const logger = Logger.make<unknown, void>((options) => {
    const entry = TestOutput.logEntry(options)
    kept.push(entry)
    recorder.record(TestAnnotation.output, [entry])
  })
  return Context.make(TestLogger, TestLogger.of({ entries: Effect.sync(() => kept.slice()) })).pipe(
    Context.add(Logger.CurrentLoggers, new Set([logger]))
  )
}))

/**
 * The logs the test running has written so far, oldest first.
 *
 * @stability unstable
 * @category accessors
 * @since 4.1.8
 */
export const entries: Effect.Effect<ReadonlyArray<TestAnnotation.OutputEntry>, never, TestLogger> = Effect.flatMap(
  Effect.service(TestLogger),
  (logger) => logger.entries
)
