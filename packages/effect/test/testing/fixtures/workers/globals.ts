// Counts its evaluations in a global: each instance of this module (one per
// URL) adds one, so a worker that ran it before under another URL sees 2
import { Effect } from "effect"
import { Assert, Test } from "effect/testing"

const global = globalThis as { etestEvaluations?: number }
global.etestEvaluations = (global.etestEvaluations ?? 0) + 1
const evaluations = global.etestEvaluations

export default Test.root([
  Test.test("its globals are its own")(Effect.sync(() => Assert.strictEquals(evaluations, 1)))
])
