/** @internal */
import type * as TestHost from "../../testing/TestHost.ts"

/**
 * Lets `HtmlPlay` inspect focus, record pointer or keyboard input, move
 * focus through `TestHtmlHost`, and watch a mounted root for dialog focus
 * transitions. Input mode determines focus-ring visibility. `move` returns
 * whether a handler produced a message, or `undefined` if no handler
 * received a focus event. `watch` returns an unsubscribe function.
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
