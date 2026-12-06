/**
 * How the view transition types several `update` calls ask for combine: `undefined` until one asks,
 * then the union in the order first asked.
 *
 * @internal
 */
export const mergeTypes = (
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined
): ReadonlyArray<string> | undefined => a === undefined ? b : b === undefined ? a : [...new Set([...a, ...b])]
