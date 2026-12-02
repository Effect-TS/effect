import type { ViewKind } from "../Native.ts"
import type { NativeNode } from "../NativeHost.ts"

/**
 * The kind of a surface's root node.
 *
 * @internal
 */
export const surface: ViewKind = { viewName: "" }

/**
 * The root of the tree the node is in: a surface's root while mounted.
 *
 * @internal
 */
export const rootOf = (n: NativeNode): NativeNode => {
  while (n.parent !== undefined) n = n.parent
  return n
}

/**
 * Whether the node has a native view: it is in a surface's tree, and no
 * ancestor keeps its children out of native, as `ViewKind.children` does.
 *
 * @internal
 */
export const mounted = (n: NativeNode): boolean => {
  for (; n.parent !== undefined; n = n.parent) {
    if (n.parent.kind.children?.(n.host) === false) return false
  }
  return n.kind === surface
}

/**
 * Marks the node and the nodes around it for the next commit.
 *
 * @internal
 */
export const markDirty = (n: NativeNode | undefined) => {
  while (n !== undefined && !n.dirty) {
    n.dirty = true
    n = n.parent
    if (n !== undefined) n.kidsChanged = true
  }
}

/**
 * Matches the props whose values are colours.
 *
 * @internal
 */
export const isColor = /(^c|C)olor(Android)?$/

// React Native 0.83 requires these `experimental_` names; 0.88 still accepts
// them. Remove this mapping once the minimum peer version is above 0.83.
/** @internal */
export const experimentalProps: ReadonlyMap<string, string> = new Map(
  ["backgroundImage", "backgroundSize", "backgroundPosition", "backgroundRepeat"]
    .map((name) => [name, "experimental_" + name])
)
