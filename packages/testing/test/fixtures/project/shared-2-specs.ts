// A file that imports `shared.ts` and says how many times it was evaluated
import { Effect } from "effect"
import { Assert, Test } from "effect/testing"
import { basename } from "node:path"
import { evaluations } from "./shared.ts"

export default Test.root("shared 2")([
  Test.test(`evaluations: ${evaluations}`)(
    Effect.sync(() => Assert.strictEquals(basename("project/shared.ts"), "shared.ts"))
  )
])
