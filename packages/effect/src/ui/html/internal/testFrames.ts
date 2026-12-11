/** @internal */

/**
 * Connects `HtmlPlay` to the sources `TestAnimationFrames.make` creates:
 * each one's `fire`, returning how many listeners the frame ran.
 *
 * @internal
 */
export const sources = new WeakMap<object, (delta: number) => number>()
