import * as Context from "../../Context.ts"
import type * as Logger from "../../Logger.ts"
import type { Entry } from "../TestLogger.ts"

// The logger that captures the logs of what is running, an attempt of a test
// or what a suite runs itself, for its telemetry. A test logger hands every
// log to it, so the logs are captured whichever test logger a test runs with:
// the one of its test services, or one a layer of a spec provides again
// (`TestServices.layer`). In a module of its own, so that `TestLogger` does
// not import the OTLP modules.
export const CurrentLogCapture: Context.Reference<Logger.Logger<unknown, void> | undefined> = Context.Reference<
  Logger.Logger<unknown, void> | undefined
>("effect/testing/internal/logCapture/CurrentLogCapture", { defaultValue: () => undefined })

// The public layer and the runner replace an enclosing test logger the
// same way. Other loggers keep their order and receive each log once.
export const kept = new WeakMap<Logger.Logger<unknown, unknown>, Array<Entry>>()

export const withTestLogger = (
  current: ReadonlySet<Logger.Logger<unknown, unknown>>,
  logger: Logger.Logger<unknown, void>
): ReadonlySet<Logger.Logger<unknown, unknown>> => {
  const next = new Set<Logger.Logger<unknown, unknown>>()
  for (const other of current) {
    if (!kept.has(other)) next.add(other)
  }
  next.add(logger)
  return next
}
