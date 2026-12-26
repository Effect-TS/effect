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

const makeRunMain = (options: { readonly reraiseSignal: boolean; readonly handleSighup: boolean }) =>
  Runtime.makeRunMain(({
    fiber,
    teardown
  }) => {
    const signals: ReadonlyArray<NodeJS.Signals> = options.handleSighup
      ? ["SIGINT", "SIGTERM", "SIGHUP"]
      : ["SIGINT", "SIGTERM"]
    let receivedSignal: NodeJS.Signals | undefined

    fiber.addObserver((exit) => {
      for (const signal of signals) {
        process.removeListener(signal, onSignal)
      }
      teardown(exit, (code) => {
        if (options.reraiseSignal && receivedSignal !== undefined) {
          // Re-raise so the parent can observe signal termination. If the
          // process survives, fall through to the teardown's exit code.
          process.kill(process.pid, receivedSignal)
        }
        if (receivedSignal !== undefined || code !== 0) {
          process.exit(code)
        }
      })
    })

    function onSignal(signal: NodeJS.Signals) {
      receivedSignal ??= signal
      fiber.interruptUnsafe(fiber.id)
    }

    for (const signal of signals) {
      process.on(signal, onSignal)
    }
  })

/**
 * Runs an Effect as the Node process main program, interrupting the fiber on
 * `SIGINT` or `SIGTERM` and invoking the configured teardown to determine the
 * process exit code.
 *
 * **Details**
 *
 * On POSIX, `reraiseSignal` re-raises the received signal when teardown calls
 * `onExit`. If the process survives the signal, the runtime exits with the
 * teardown's code.
 *
 * With `handleSighup`, `SIGHUP` also interrupts the main fiber, as `SIGINT` and
 * `SIGTERM` do.
 *
 * @stability unstable
 * @category running
 * @since 4.0.0
 */
export const runMain: {
  (
    options?: {
      readonly disableErrorReporting?: boolean | undefined
      readonly teardown?: Runtime.Teardown | undefined
      readonly reraiseSignal?: boolean | undefined
      readonly handleSighup?: boolean | undefined
    }
  ): <E, A>(effect: Effect.Effect<A, E>) => void
  <E, A>(
    effect: Effect.Effect<A, E>,
    options?: {
      readonly disableErrorReporting?: boolean | undefined
      readonly teardown?: Runtime.Teardown | undefined
      readonly reraiseSignal?: boolean | undefined
      readonly handleSighup?: boolean | undefined
    }
  ): void
} = dual(
  (args) => Effect.isEffect(args[0]),
  <E, A>(
    effect: Effect.Effect<A, E>,
    options?: {
      readonly disableErrorReporting?: boolean | undefined
      readonly teardown?: Runtime.Teardown | undefined
      readonly reraiseSignal?: boolean | undefined
      readonly handleSighup?: boolean | undefined
    }
  ): void =>
    makeRunMain({ reraiseSignal: options?.reraiseSignal === true, handleSighup: options?.handleSighup === true })(
      effect,
      options
    )
)
