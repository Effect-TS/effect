import { Effect } from "effect"
import * as Direct from "effect/Effect"
import { Test } from "effect/testing"
import * as Subpath from "effect/testing/Test"

const native = Reflect.get(globalThis, "nativeImports")
export default Test.root([
  Test.test("shares the worker's Effect and Test functions")(Effect.sync(() => {
    if (Effect.gen !== native.gen || Direct.gen !== native.gen) throw new Error("duplicate Effect")
    if (Test.test !== native.test || Subpath.test !== native.test) throw new Error("duplicate Test")
  }))
])
