/**
 * Pure tag registry and text-node guards with zero NativeScript runtime
 * imports, so testing helpers can tag fake views in Node without loading
 * `@nativescript/core` or `@triniwiz/nativescript-masonkit`.
 */
import type { View as NSView } from "@nativescript/core"
import type { MasonNode, MasonTextNode } from "../MasonHost.ts"

const tagNames = new WeakMap<object, string>()

export const isTextNode = (node: MasonNode): node is MasonTextNode =>
  typeof node === "object" && node !== null && (node as MasonTextNode)._kind === "text"

export const isViewNode = (node: MasonNode): node is NSView => !isTextNode(node)

export const getTagName = (node: MasonNode): string | undefined => {
  if (isTextNode(node)) return "#text"
  return tagNames.get(node) ?? (node as { cssType?: string }).cssType?.toLowerCase()
}

export const setTagName = (node: NSView, tag: string): void => {
  tagNames.set(node, tag.toLowerCase())
}
