/**
 * Deno helper for running a root Effect program.
 *
 * @stability unstable
 * @since 4.0.0
 */

import * as Effect from "effect/Effect"
import { dual } from "effect/Function"
import * as Runtime from "effect/Runtime"

/**
 * Run an Effect as the entrypoint to a Deno application.
 *
 * **Details**
 *
 * When `reraiseSignal` is `true`, a received `SIGINT` or `SIGTERM` is sent to
 * the process again after teardown, so the process is terminated by the signal
 * instead of exiting with the teardown's code.
 *
 * **Gotchas**
 *
 * With `reraiseSignal`, the process still exits with the teardown's code on
 * Windows, as PID 1, or when something else listens for the signal. In the last
 * case the exit is delayed by 500 milliseconds.
 *
 * @stability unstable
 * @category running
 * @since 4.0.0
 */

export const runMain: {
  (
    options?: {
      readonly disableErrorReporting?: boolean | undefined
      readonly reraiseSignal?: boolean | undefined
      readonly teardown?: Runtime.Teardown | undefined
    }
  ): <E, A>(effect: Effect.Effect<A, E>) => void
  <E, A>(
    effect: Effect.Effect<A, E>,
    options?: {
      readonly disableErrorReporting?: boolean | undefined
      readonly reraiseSignal?: boolean | undefined
      readonly teardown?: Runtime.Teardown | undefined
    }
  ): void
} = dual((args) => Effect.isEffect(args[0]), <E, A>(
  effect: Effect.Effect<A, E>,
  options?: {
    readonly disableErrorReporting?: boolean | undefined
    readonly reraiseSignal?: boolean | undefined
    readonly teardown?: Runtime.Teardown | undefined
  }
) =>
  Runtime.makeRunMain(({
    fiber,
    teardown
  }) => {
    let receivedSignal: "SIGINT" | "SIGTERM" | undefined

    fiber.addObserver((exit) => {
      Deno.removeSignalListener("SIGINT", onSigint)
      Deno.removeSignalListener("SIGTERM", onSigterm)
      teardown(exit, (code) => {
        // Deno segfaults when it re-raises a signal as PID 1.
        if (receivedSignal && options?.reraiseSignal && Deno.build.os !== "windows" && Deno.pid !== 1) {
          Deno.kill(Deno.pid, receivedSignal)
          // The signal is delivered asynchronously, so exiting now could win.
          setTimeout(() => Deno.exit(code), 500)
        } else if (receivedSignal || code !== 0) {
          Deno.exit(code)
        }
      })
    })

    function onSignal(signal: "SIGINT" | "SIGTERM"): void {
      receivedSignal ??= signal
      fiber.interruptUnsafe(fiber.id)
    }
    const onSigint = () => onSignal("SIGINT")
    const onSigterm = () => onSignal("SIGTERM")

    Deno.addSignalListener("SIGINT", onSigint)
    Deno.addSignalListener("SIGTERM", onSigterm)
  })(effect, options))
