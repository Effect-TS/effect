import { Test } from "effect/testing"

export default Test.root([
  Test.fn({ label: "stuck", timeout: "25 millis", retries: 1, failing: true })(() => {
    Object.assign(globalThis, { etestEvaluations: 1 })
    return new Promise<void>(() => {})
  })
])
