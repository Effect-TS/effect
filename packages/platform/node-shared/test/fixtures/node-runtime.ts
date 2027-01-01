import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime"
import * as Effect from "effect/Effect"

const mode = process.argv[2]

if (mode === "listener") {
  process.on("SIGTERM", () => {})
}

NodeRuntime.runMain(
  Effect.sync(() => console.log("ready")).pipe(
    Effect.andThen(Effect.never),
    Effect.ensuring(Effect.sync(() => console.log("finalized")))
  ),
  { reraiseSignal: mode !== "default" }
)
