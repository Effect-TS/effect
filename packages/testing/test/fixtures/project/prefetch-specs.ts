import { Effect } from "effect"
import { Assert, Test } from "effect/testing"
import { evaluations } from "./prefetch-parent.ts"

export default Test.root([
  Test.test("lazy")(Effect.promise(async () => {
    Assert.strictEquals(evaluations, 1)
    Assert.strictEquals((await import("./other-consumer.ts")).default, "shared")
  }))
])
