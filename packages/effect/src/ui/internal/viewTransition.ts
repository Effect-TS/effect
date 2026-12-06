/**
 * How the view transition types several `update` calls ask for combine: `undefined` until one asks,
 * then the distinct types in the order first asked, as the host's transition gets them.
 *
 * @internal
 */
export const mergeTypes = (
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined
): ReadonlyArray<string> | undefined => b === undefined ? a : [...new Set(a === undefined ? b : [...a, ...b])]
