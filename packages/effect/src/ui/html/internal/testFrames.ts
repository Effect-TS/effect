/** @internal */
import type * as HtmlSubscription from "../HtmlSubscription.ts"

/**
 * The sources `TestAnimationFrames.make` made, which `HtmlPlay` fires.
 * Test-only, so the browser build never carries it.
 *
 * @internal
 */
export const fakes = new WeakSet<HtmlSubscription.AnimationFrames>()
