import { getStackTraceLimit } from "./stackTraceLimit.ts"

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

// Captured sites have no message. Headerless stacks start with a real frame.
/** @internal */
export const frames = (site: CallSite): string => {
  const stack = read(site)
  if (!stack) return ""
  const trace = stack.replace(/^Error(?:: )?(?:\r?\n|$)/, "")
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
