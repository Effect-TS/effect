// Output a test or setup writes, as `TestAnnotation.output` entries: logs (for
// `TestLogger`) and console calls (for the test services' `TestConsole`).
import * as Cause from "../Cause.ts"
import type * as Console from "../Console.ts"
import * as Formatter from "../Formatter.ts"
import type * as Logger from "../Logger.ts"
import * as References from "../References.ts"
import type * as TestAnnotation from "../testing/TestAnnotation.ts"

const formatArgument = (argument: unknown): string =>
  typeof argument === "string" ? argument : Formatter.format(argument)

const formatMessage = (message: unknown): string =>
  Array.isArray(message) ? message.map(formatArgument).join(" ") : formatArgument(message)

/** @internal */
export const logEntry = (options: Logger.Options<unknown>): TestAnnotation.OutputEntry => {
  const { cause, fiber, logLevel, message } = options
  const text = cause.reasons.length === 0 ? formatMessage(message) : `${formatMessage(message)}\n${Cause.pretty(cause)}`
  const annotations = Object.entries(fiber.getRef(References.CurrentLogAnnotations))
  return annotations.length === 0
    ? { source: "log", level: logLevel, message: text }
    : {
      source: "log",
      level: logLevel,
      message: text,
      annotations: Object.fromEntries(annotations.map(([key, value]) => [key, formatArgument(value)]))
    }
}

const consoleMethods = ["log", "error", "warn", "info", "debug", "trace", "dir", "table", "assert"] as const

/** @internal */
export const recordingConsole = <C extends Console.Console>(
  console: C,
  record: (entry: TestAnnotation.OutputEntry) => void
): C => {
  const recording: Record<string, unknown> = { ...console as object }
  for (const method of consoleMethods) {
    recording[method] = (...args: ReadonlyArray<unknown>) => {
      record({ source: "console", level: method, message: formatMessage(args) })
      return (console[method] as (...args: ReadonlyArray<unknown>) => void)(...args)
    }
  }
  return recording as C
}
