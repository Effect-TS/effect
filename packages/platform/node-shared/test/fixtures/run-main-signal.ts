import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime"
import * as Effect from "effect/Effect"
import { writeSync } from "node:fs"

// Writes synchronously, since the process may end by a signal right after.
const log = (line: string) => Effect.sync(() => writeSync(1, `${line}\n`))

Effect.gen(function*() {
  yield* Effect.addFinalizer(() => log("finalized"))
  yield* log("ready")
  return yield* Effect.never
}).pipe(
  Effect.scoped,
  NodeRuntime.runMain({
    reraiseSignal: process.argv.includes("reraise"),
    handleSighup: process.argv.includes("sighup")
  })
)
