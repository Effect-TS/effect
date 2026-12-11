/**
 * Attributes as written, for elements an extension draws from their
 * attributes rather than the host's native views.
 */
import type { MasonNode } from "../MasonHost.ts"

/** @internal */
export interface AttrStore {
  readonly get: (node: MasonNode) => Readonly<Record<string, string>>
  readonly set: (node: MasonNode, name: string, value: string | undefined) => void
}

/** @internal */
export function makeAttrStore(): AttrStore {
  const attrs = new WeakMap<MasonNode, Record<string, string>>()
  return {
    get: (node) => attrs.get(node) ?? {},
    set: (node, name, value) => {
      let record = attrs.get(node)
      if (record === undefined) {
        record = {}
        attrs.set(node, record)
      }
      if (value === undefined) delete record[name]
      else record[name] = value
    }
  }
}
