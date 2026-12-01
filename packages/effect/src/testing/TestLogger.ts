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
 * reports them with its result. Every test and every setup gets one of its
 * own (`TestEnvironment.layer`).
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
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as Formatter from "../Formatter.ts"
import * as Layer from "../Layer.ts"
import * as Logger from "../Logger.ts"
import * as References from "../References.ts"
import * as TestAnnotation from "./TestAnnotation.ts"

const formatArgument = (argument: unknown): string =>
  typeof argument === "string" ? argument : Formatter.format(argument)

const formatMessage = (message: unknown): string =>
  Array.isArray(message) ? message.map(formatArgument).join(" ") : formatArgument(message)

// A log as an output entry: its level, its message (with its cause, if any),
// and its log annotations
const logEntry = ({ cause, fiber, logLevel, message }: Logger.Options<unknown>): TestAnnotation.OutputEntry => {
  const text = cause.reasons.length === 0 ? formatMessage(message) : `${formatMessage(message)}\n${Cause.pretty(cause)}`
  const annotations = Object.entries(fiber.getRef(References.CurrentLogAnnotations))
  return annotations.length === 0
    ? { level: logLevel, message: text }
    : {
      level: logLevel,
      message: text,
      annotations: Object.fromEntries(annotations.map(([key, value]) => [key, formatArgument(value)]))
    }
}

// What each test logger has kept, by logger
const kept = new WeakMap<Logger.Logger<unknown, void>, Array<TestAnnotation.OutputEntry>>()

/**
 * Replaces the loggers of what it is provided to with one that keeps every
 * log, recording each on the test or setup that logs it as
 * `TestAnnotation.output` (its `TestAnnotation.CurrentRecorder`), also when
 * tests share the logger.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layer: Layer.Layer<never> = Layer.effectContext(Effect.sync(() => {
  const entries: Array<TestAnnotation.OutputEntry> = []
  const logger = Logger.make<unknown, void>((options) => {
    const entry = logEntry(options)
    entries.push(entry)
    options.fiber.getRef(TestAnnotation.CurrentRecorder).record(TestAnnotation.output, [entry])
  })
  kept.set(logger, entries)
  return Context.make(Logger.CurrentLoggers, new Set([logger]))
}))

/**
 * The logs the test logger among the current loggers has kept so far, oldest
 * first: those of the test running, or of every test and setup sharing its
 * environment.
 *
 * **Details**
 *
 * It reads the test logger among the current loggers, as `TestClock.adjust`
 * reads the test clock, and dies when there is none: when the test runs
 * without the {@link layer}.
 *
 * @stability unstable
 * @category accessors
 * @since 4.1.8
 */
export const entries: Effect.Effect<ReadonlyArray<TestAnnotation.OutputEntry>> = Effect.withFiber((fiber) => {
  for (const logger of fiber.getRef(Logger.CurrentLoggers)) {
    const entries = kept.get(logger as Logger.Logger<unknown, void>)
    if (entries !== undefined) return Effect.succeed(entries.slice())
  }
  return Effect.die(new Error("TestLogger.entries: no test logger is among the current loggers"))
})
