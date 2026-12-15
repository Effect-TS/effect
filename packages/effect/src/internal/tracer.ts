import type * as Tracer from "../Tracer.ts"
import { getStackTraceLimit, lazyFrame, setStackTraceLimit } from "./stackTrace.ts"

/** @internal */
export const addSpanStackTrace = <A extends Tracer.TraceOptions>(
  options: A | undefined
): A => {
  if (options?.captureStackTrace === false) {
    return options
  } else if (options?.captureStackTrace !== undefined && typeof options.captureStackTrace !== "boolean") {
    return options
  }
  const limit = getStackTraceLimit()
  if (limit === 0 && options?.captureStackTrace !== true) {
    return { ...options, captureStackTrace: false } as A
  }
  let traceError: globalThis.Error
  setStackTraceLimit(3)
  try {
    traceError = new Error()
  } finally {
    setStackTraceLimit(limit)
  }
  return {
    ...options,
    captureStackTrace: lazyFrame(traceError, 3)
  } as A
}
