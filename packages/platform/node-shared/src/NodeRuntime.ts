/**
 * Node-compatible process runner for Effect programs.
 *
 * This module provides the shared `runMain` implementation used by
 * Node-compatible platform packages. It runs one Effect as the main process
 * fiber, interrupts that fiber on `SIGINT` or `SIGTERM`, and delegates final
 * exit-code handling to the configured teardown.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Effect from "effect/Effect"
import { dual } from "effect/Function"
import * as Runtime from "effect/Runtime"

/**
 * Runs an Effect as the Node process main program, interrupting the fiber on
 * `SIGINT` or `SIGTERM` and invoking the configured teardown to determine the
 * process exit code.
 *
 * **Details**
 *
 * When `reraiseSignal` is `true`, a received `SIGINT` or `SIGTERM` is sent to
 * the process again after teardown, so the process is terminated by the signal
 * instead of exiting with the teardown's code.
 *
 * **Gotchas**
 *
 * With `reraiseSignal`, process `exit` listeners do not run when the signal
 * terminates the process. The process still exits with the teardown's code on
 * Windows, as PID 1, or when something else listens for the signal.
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
    let receivedSignal: NodeJS.Signals | undefined

    fiber.addObserver((exit) => {
      process.removeListener("SIGINT", onSignal)
      process.removeListener("SIGTERM", onSignal)
      teardown(exit, (code) => {
        if (receivedSignal && options?.reraiseSignal && process.platform !== "win32") {
          process.kill(process.pid, receivedSignal)
        }
        if (receivedSignal || code !== 0) {
          process.exit(code)
        }
      })
    })

    function onSignal(signal: NodeJS.Signals) {
      receivedSignal ??= signal
      fiber.interruptUnsafe(fiber.id)
    }

    process.on("SIGINT", onSignal)
    process.on("SIGTERM", onSignal)
  })(effect, options))
