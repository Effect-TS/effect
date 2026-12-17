/** @internal */
import type * as TestHost from "../../testing/TestHost.ts"

/**
 * Connects `HtmlPlay` to `TestHtmlHost` focus tracking. Input mode determines
 * focus-ring visibility. `move` returns whether a handler produced a message,
 * or `undefined` if no handler received a focus event. `watch` tracks dialog
 * focus transitions on a mounted root until unsubscribed.
 *
 * @internal
 */
export interface Control {
  readonly active: () => TestHost.TestElement | undefined
  readonly input: (pointer: boolean) => void
  readonly move: (to: TestHost.TestElement | undefined) => boolean | undefined
  readonly watch: (root: TestHost.TestElement) => () => void
}

/** @internal */
export const controls = new WeakMap<object, Control>()
