import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.root([
  Test.test({ label: "stuck", timeout: "25 millis", retries: 1 })(Effect.uninterruptible(Effect.suspend(() => {
    Object.assign(globalThis, { etestEvaluations: 1 })
    return Effect.never
  })))
])
