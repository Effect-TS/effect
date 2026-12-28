import type * as Cause from "../../Cause.ts"
import type * as TestEvent from "../runner/TestEvent.ts"

export const failureCauseOf = (event: TestEvent.RunEvent): Cause.Cause<unknown> | undefined => {
  switch (event._tag) {
    case "FileFailed":
      return event.cause
    case "FileEvent": {
      const inner = event.event
      if (inner._tag === "SuiteFailed") return inner.cause
      if (inner._tag === "TestEnded" && inner.result._tag === "Failed") return inner.result.cause
    }
  }
  return undefined
}

// Multiple failed makers and releases can belong to the same suite.
// Keep all events, but charge the owner only once within its job.
export const makeFailureCounter = () => {
  const seen = new Set<string>()
  return (event: TestEvent.RunEvent): number => {
    if (event._tag !== "FileEvent" || event.event._tag !== "SuiteFailed") {
      return failureCauseOf(event) === undefined ? 0 : 1
    }
    const key = `${event.job}/${event.event.id}`
    if (seen.has(key)) return 0
    seen.add(key)
    return 1
  }
}
