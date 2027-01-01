import * as DenoRuntime from "@effect/platform-deno/DenoRuntime"
import * as Effect from "effect/Effect"

const mode = process.argv[2]

if (mode === "listener") {
  Deno.addSignalListener("SIGTERM", () => {})
}

DenoRuntime.runMain(
  // Yield first, so `runMain` is listening for signals before the parent sends one.
  Effect.yieldNow.pipe(
    Effect.andThen(Effect.sync(() => console.log("ready"))),
    Effect.andThen(Effect.never),
    Effect.ensuring(Effect.sync(() => console.log("finalized")))
  ),
  mode === "default" ? undefined : {
    reraiseSignal: true,
    teardown: mode === "listener" ? (_exit, onExit) => onExit(42) : undefined
  }
)
