/**
 * Merges the view transition types of several `update` calls: `undefined` until one asks, then the
 * distinct types in the order first asked.
 *
 * @internal
 */
export const mergeTypes = (
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined
): ReadonlyArray<string> | undefined => b === undefined ? a : [...new Set(a === undefined ? b : [...a, ...b])]
