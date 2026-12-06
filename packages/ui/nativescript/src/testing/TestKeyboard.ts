/**
 * A `Keyboard` for tests: the test shows and hides it with `emit`, and
 * counts the dismissals the app asks for.
 *
 * **Example** (Showing the keyboard)
 *
 * ```ts
 * import { TestKeyboard } from "@effect/ui-nativescript/testing"
 *
 * const keyboard = TestKeyboard.make()
 * // Provide `keyboard.layer` to the app, then:
 * keyboard.emit({ visible: true, height: 336, durationMs: 250, phase: "visible" })
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import { initialKeyboardState, Keyboard, type KeyboardState } from "../NativeScriptKeyboard.ts"

/**
 * A test keyboard and its controls.
 *
 * **Details**
 *
 * `emit` sets the state and sends it to every `changes` subscriber.
 * `dismiss` counts the call and, while the keyboard shows, emits the hidden
 * state with a `durationMs` of 0.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TestKeyboard {
  readonly layer: Layer.Layer<Keyboard>
  readonly emit: (state: KeyboardState) => void
  readonly dismissCount: () => number
}

/**
 * Makes a test keyboard, hidden.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const make = (): TestKeyboard => {
  let latest = initialKeyboardState
  let dismissCount = 0
  const listeners = new Set<(state: KeyboardState) => void>()

  const emit = (state: KeyboardState) => {
    latest = state
    for (const listener of listeners) listener(state)
  }

  const layer = Layer.succeed(Keyboard, {
    current: Effect.sync(() => latest),
    changes: Stream.callback<KeyboardState>((queue) =>
      Effect.gen(function*() {
        const listener = (state: KeyboardState) => {
          Queue.offerUnsafe(queue, state)
        }
        listeners.add(listener)
        yield* Effect.addFinalizer(() => Effect.sync(() => listeners.delete(listener)))
      })
    ),
    dismiss: Effect.sync(() => {
      dismissCount += 1
      if (latest.visible) emit({ visible: false, height: 0, durationMs: 0, phase: "hidden" })
    })
  })

  return { layer, emit, dismissCount: () => dismissCount }
}
