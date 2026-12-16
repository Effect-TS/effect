import type * as Tracer from "../Tracer.ts"
import { getStackTraceLimit, setStackTraceLimit } from "./stackTraceLimit.ts"

/** @internal */
export interface ErrorWithStackTraceLimit {
  stackTraceLimit?: number | undefined
}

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
    captureStackTrace: spanCleaner(() => traceError.stack)
  } as A
}

const errorHeader = /^Error(?:: )?(?:\r?\n|$)/

/** Select a one-based frame from a message-free Error, preserving indentation for Atom labels. @internal */
export const stackLine = (stack: string, line: number): string | undefined => {
  const lines = stack.split(/\r?\n/, line + 1)
  return lines[errorHeader.test(stack) ? line : line - 1]
}

/** @internal */
export const makeStackCleaner = (line: number) => (stack: () => string | undefined): () => string | undefined => {
  let cache: string | undefined
  return () => {
    if (cache !== undefined) return cache
    const trace = stack()
    if (!trace) return undefined
    cache = stackLine(trace, line)?.trim()
    return cache
  }
}

const spanCleaner = makeStackCleaner(3)

/** @internal */
export type CallSite = Pick<Error, "stack">

// Capture without a message and skip through the boundary by function identity.
/** @internal */
export const captureSite = (boundary: Function): CallSite => {
  if (getStackTraceLimit() === 0) return {}
  try {
    const { captureStackTrace } = Error as ErrorConstructor & {
      captureStackTrace?: (target: object, boundary: Function) => void
    }
    if (typeof captureStackTrace === "function") {
      const site: CallSite = Object.create(Error.prototype)
      captureStackTrace(site, boundary)
      return site
    }
  } catch {
    // Native capture is optional.
  }
  return new Error()
}

// Custom formatters can throw or return values other than strings.
const read = (site: CallSite): string | undefined => {
  try {
    const stack = site.stack
    return typeof stack === "string" ? stack : undefined
  } catch {
    return undefined
  }
}

// Captured sites have no message. Headerless stacks start with a real frame.
/** @internal */
export const frames = (site: CallSite): string => {
  const stack = read(site)
  if (!stack) return ""
  const trace = stack.replace(errorHeader, "")
  return trace ? "\n" + trace : ""
}

/** @internal */
export const setStack = (error: Error, stack: string): void => {
  try {
    error.stack = stack
  } catch {
    // A frozen error or a formatter invoked by the setter must not mask the failure.
  }
}
