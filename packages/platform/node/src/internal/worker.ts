import type * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import type * as Duration from "effect/Duration"

// Keep the test adapter's live deadlines local to shutdown. Host callbacks
// and ordinary Node workers retain the clock supplied by their caller.
export const Shutdown = Context.Reference<
  {
    readonly clock: Clock.Clock
    readonly disconnectTimeout: Duration.Duration
  } | undefined
>("@effect/platform-node/NodeWorker/Shutdown", { defaultValue: () => undefined })
