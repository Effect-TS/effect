import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.root([
  Test.beforeEach(Effect.addFinalizer(() => Effect.die("release failed"))),
  Test.afterEach(Effect.uninterruptible(Effect.never), { timeout: "25 millis" }),
  Test.test({ label: "stuck", retries: 1 })(Effect.sync(() => {
    Object.assign(globalThis, { etestEvaluations: 1 })
  }))
])
