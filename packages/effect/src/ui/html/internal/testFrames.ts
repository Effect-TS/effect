/** @internal */
import type * as HtmlSubscription from "../HtmlSubscription.ts"

/**
 * Sources made by `TestAnimationFrames.make`, the only ones `HtmlPlay`
 * fires. Kept out of `frames.ts`, which ships to browsers.
 *
 * @internal
 */
export const fakes = new WeakSet<HtmlSubscription.AnimationFrames>()
