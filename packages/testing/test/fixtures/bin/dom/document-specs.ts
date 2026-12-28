import { Effect } from "effect"
import { Assert, Test } from "effect/testing"

const global = globalThis as Record<string, any>

export default Test.root([
  Test.test("sees document")(Effect.sync(() => {
    Assert.strictEquals(typeof global.document, "object")
    Assert.strictEquals(global.window, globalThis)
  }))
])
