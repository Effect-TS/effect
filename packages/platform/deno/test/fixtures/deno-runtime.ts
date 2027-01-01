import * as DenoRuntime from "@effect/platform-deno/DenoRuntime"
import * as Effect from "effect/Effect"

const mode = process.argv[2]

if (mode === "listener") {
  Deno.addSignalListener("SIGTERM", () => {})
}

DenoRuntime.runMain(
  Effect.sync(() => console.log("ready")).pipe(
    Effect.andThen(Effect.never),
    Effect.ensuring(Effect.sync(() => console.log("finalized")))
  ),
  { reraiseSignal: mode !== "default" }
)
