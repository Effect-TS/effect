/**
 * A logger for tests, which keeps what a test logs. {@link entries} reads the
 * logs kept so far, whatever the `telemetry` setting is, and when the test's
 * telemetry is captured, each log is part of it (`TestTelemetry.logs`). A
 * suite has one too, for what it runs itself: its `shared` layer, its hooks
 * and what makes its dynamic specs.
 *
 * It is added to the loggers already there, which keep logging: the default
 * logger writes to the test's `TestConsole` (or to the console, when a test
 * runs live), and the tracer logger adds the logs to the current span.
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
 * @since 4.3.0
 */
import * as Cause from "../Cause.ts"
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import * as Formatter from "../Formatter.ts"
import * as Layer from "../Layer.ts"
import * as Logger from "../Logger.ts"
import * as References from "../References.ts"
import * as LogCapture from "./internal/logCapture.ts"

/**
 * A log captured by {@link make}, with its level, formatted message, and log
 * annotations.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Entry {
  readonly level: string
  readonly message: string
  readonly annotations?: Readonly<Record<string, string>> | undefined
}

const formatArgument = (argument: unknown): string =>
  typeof argument === "string" ? argument : Formatter.format(argument)

const formatMessage = (message: unknown): string =>
  Array.isArray(message) ? message.map(formatArgument).join(" ") : formatArgument(message)

// A log as an entry: its level, its message (with its cause, if any),
// and its log annotations
const logEntry = ({ cause, fiber, logLevel, message }: Logger.Options<unknown>): Entry => {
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

/**
 * Creates a logger that keeps every log in memory for {@link entries} to read,
 * and hands each to the telemetry of the test or the suite that logs, when it
 * is captured.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make: Effect.Effect<Logger.Logger<unknown, void>> = Effect.sync(() => {
  const entries: Array<Entry> = []
  const logger = Logger.make<unknown, void>((options) => {
    entries.push(logEntry(options))
    // for the telemetry of the test or the suite that logs, when it is captured
    options.fiber.getRef(LogCapture.CurrentLogCapture)?.log(options)
  })
  LogCapture.kept.set(logger, entries)
  return logger
})

/**
 * Adds a logger that keeps every log ({@link make}) to the current loggers of
 * what it is provided to, for {@link entries} to read, and for the telemetry
 * of the test or the suite that logs, also when tests share the logger.
 *
 * **Details**
 *
 * The loggers already there stay (`Logger.defaultLogger` and
 * `Logger.tracerLogger` by default), except another test logger, which this
 * one takes the place of, so a log is kept once.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer: Layer.Layer<never> = Layer.effectContext(Effect.gen(function*() {
  const logger = yield* make
  const current = yield* Logger.CurrentLoggers
  return Context.make(Logger.CurrentLoggers, LogCapture.withTestLogger(current, logger))
}))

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
 * @since 4.3.0
 */
export const entries: Effect.Effect<ReadonlyArray<Entry>> = Effect.withFiber((fiber) => {
  for (const logger of fiber.getRef(Logger.CurrentLoggers)) {
    const entries = LogCapture.kept.get(logger)
    if (entries !== undefined) return Effect.succeed(entries.slice())
  }
  return Effect.die(new Error("TestLogger.entries: no test logger is among the current loggers"))
})
