import { Effect } from "effect"
import { Test } from "effect/testing"

export default Test.root([
  Test.test({ tags: ["crash"], label: "throws later" })(
    Effect.sync(() => {
      setTimeout(() => {
        throw new Error("thrown outside any test")
      }, 0)
    }).pipe(Effect.andThen(Effect.never))
  ),
  Test.test({ tags: ["rejection"], label: "rejects" })(
    Effect.sync(() => {
      void Promise.reject(new Error("rejected outside any test"))
    }).pipe(Effect.andThen(Effect.never))
  ),
  Test.test({ tags: ["exit"], label: "exits" })(Effect.sync(() => process.exit(0))),
  Test.test({ tags: ["output-exit"], label: "writes and exits" })(Effect.sync(() => {
    process.stderr.write("last words\n")
    process.exit(1)
  }))
])
