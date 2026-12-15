/**
 * Native stack capture and safe manipulation of `Error.stackTraceLimit` in environments
 * where intrinsics may be frozen (e.g., SES / hardened JavaScript or
 * deterministic sandboxes such as Temporal). When the property is non-writable,
 * mutating it throws, so all manipulation here degrades to a best-effort,
 * silent no-op.
 *
 * Callers that select frames by line number construct their errors inline
 * so the frame offsets stay unchanged.
 *
 * @internal
 */
interface ErrorWithStackTraceLimit {
  stackTraceLimit?: number | undefined
}

/**
 * Get the current `Error.stackTraceLimit` value.
 * Returns `undefined` if the property doesn't exist.
 *
 * @internal
 */
export const getStackTraceLimit = (): number | undefined => {
  try {
    return (Error as ErrorWithStackTraceLimit).stackTraceLimit
  } catch {
    // Disable optional capture when the host denies access to the limit.
    return 0
  }
}

/**
 * Safely set `Error.stackTraceLimit` if possible, otherwise no-op.
 *
 * Accepts `undefined` so a value read via {@link getStackTraceLimit} can be
 * restored faithfully.
 *
 * @internal
 */
export const setStackTraceLimit = (value: number | undefined): void => {
  try {
    // Reflect.set also handles a limit frozen after module initialization.
    Reflect.set(Error, "stackTraceLimit", value)
  } catch {
    // A host-provided setter may throw.
  }
}

/** @internal */
export type CallSite = Pick<Error, "stack">

// Capture without a message and skip through the boundary by function identity.
/** @internal */
export const capture = (boundary: Function): CallSite => {
  if (getStackTraceLimit() === 0) return {}
  try {
    const { captureStackTrace } = Error as ErrorConstructor & {
      captureStackTrace?: (target: object, boundary: Function) => void
    }
    if (captureStackTrace !== undefined) {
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

/** @internal */
export const stackHeader = (name: string, message: string): string => `${name}: ${message.replace(/[\r\n]+/g, " ")}`

// Strip only a known header. Headerless stacks start with a real frame.
/** @internal */
export const stripHeader = (stack: string, header: string): string | undefined => {
  if (!stack.startsWith(header)) return undefined
  const end = header.length
  if (stack.length === end) return ""
  if (stack[end] === "\n") return stack.slice(end)
  if (stack.startsWith("\r\n", end)) return stack.slice(end + 1)
  return undefined
}

/** @internal */
export const frames = (site: CallSite, name = "Error", message = ""): string => {
  const stack = read(site)
  if (!stack) return ""
  const header = message ? `${name}: ${message}` : name
  return stripHeader(stack, header) ?? stripHeader(stack, stackHeader(name, message)) ?? "\n" + stack
}

// frames always prefixes the first frame with a newline, even on engines
// that omit the Error header. Callers count frames starting at one.
/** @internal */
export const stackLine = (site: CallSite, index: number): string | undefined =>
  frames(site).split("\n", index + 1)[index]

/** Defer native stack formatting until a tracing frame is requested. @internal */
export const lazyFrame = (site: CallSite, index: number): () => string | undefined => {
  let cache: string | undefined
  let pending: CallSite | undefined = site
  return () => {
    if (pending !== undefined) {
      cache = stackLine(pending, index)?.trim()
      pending = undefined
    }
    return cache
  }
}

/** @internal */
export const setStack = (error: Error, stack: string): void => {
  try {
    error.stack = stack
  } catch {
    // A frozen error or a formatter invoked by the setter must not mask the failure.
  }
}
