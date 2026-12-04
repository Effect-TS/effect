/**
 * A logger for tests, which keeps what a test logs instead of writing it out.
 * The logs are recorded on the test as its output (`TestAnnotation.output`),
 * and {@link entries} reads them. A suite has one too, for what it runs
 * itself: its `shared` layer, its hooks and, for a dynamic suite, what makes
 * it.
 *
 * **Example** (Checking what a test logged)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestLogger } from "effect/testing"
 *
 * const spec = Test.test("logs a greeting")(function*() {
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
 * Creates a logger that keeps every log, for {@link entries} to read, and
 * records each as `TestAnnotation.output` on whatever logs it: a test, or a
 * suite (its `TestAnnotation.CurrentRecorder`).
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const make: Effect.Effect<Logger.Logger<unknown, void>> = Effect.sync(() => {
  const entries: Array<TestAnnotation.OutputEntry> = []
  const logger = Logger.make<unknown, void>((options) => {
    const entry = logEntry(options)
    entries.push(entry)
    options.fiber.getRef(TestAnnotation.CurrentRecorder).record(TestAnnotation.output, [entry])
  })
  kept.set(logger, entries)
  return logger
})

/**
 * Replaces the loggers of what it is provided to with one that keeps every
 * log ({@link make}), recording each on the test or the suite that logs it
 * as `TestAnnotation.output`, also when tests share the logger.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layer: Layer.Layer<never> = Layer.effectContext(
  Effect.map(make, (logger) => Context.make(Logger.CurrentLoggers, new Set([logger])))
)

/**
 * The logs the test logger among the current loggers has kept so far, oldest
 * first: in a test, those of its run going on; in a hook, those of what its
 * suite ran itself.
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
