/**
 * In-memory stand-ins for NativeScript and MasonKit views, for running
 * `MasonHost` in Node without an iOS or Android runtime. Pass {@link make} as
 * `MakeHostOptions.createElement`.
 *
 * @stability experimental
 * @since 4.2.0
 */
import type { View as NSView } from "@nativescript/core"
import { setTagName } from "../internal/tagStore.ts"

type Listener = (event?: Record<string, unknown>) => void

/**
 * A fake view: the native children MasonKit would hold, listeners, pseudo
 * classes and the properties the host writes.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface TestMasonView {
  readonly tag: string
  readonly cssType: string
  readonly nativeChildren: Array<unknown>
  readonly style: Record<string, unknown>
  readonly pseudoClasses: Set<string>
  readonly listeners: Map<string, Array<Listener>>
  className: string
  id: string
  visibility: string
  isEnabled: boolean
  value: string
  checked: boolean
  open: boolean
  placeholder: string
  type: string
  name: string
  cssStateChanges: number
  insertBefore: (child: unknown, ref: unknown) => void
  addChild: (child: unknown) => void
  removeChild: (child: unknown) => void
  on: (event: string, listener: Listener) => void
  off: (event: string, listener: Listener) => void
  /** Calls the listeners for `event`, as a native gesture or edit would. */
  emit: (event: string, payload?: Record<string, unknown>) => void
  addSinglePseudoClass: (name: string) => void
  deleteSinglePseudoClass: (name: string) => void
  _onCssStateChange: () => void
  [key: string]: unknown
}

/**
 * Creates a fake view for `tag`.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.0
 */
export const make = (tag: string): NSView & TestMasonView => {
  const lower = tag.toLowerCase()
  const nativeChildren: Array<unknown> = []
  const listeners = new Map<string, Array<Listener>>()
  const pseudoClasses = new Set<string>()

  const view: TestMasonView = {
    tag: lower,
    cssType: lower,
    nativeChildren,
    style: {},
    pseudoClasses,
    listeners,
    className: "",
    id: "",
    visibility: "visible",
    isEnabled: true,
    value: "",
    checked: false,
    open: false,
    placeholder: "",
    type: lower === "button" ? "submit" : "text",
    name: "",
    cssStateChanges: 0,

    insertBefore(child, ref) {
      const existing = nativeChildren.indexOf(child)
      if (existing >= 0) nativeChildren.splice(existing, 1)
      const idx = ref == null ? -1 : nativeChildren.indexOf(ref)
      if (idx < 0) nativeChildren.push(child)
      else nativeChildren.splice(idx, 0, child)
    },

    addChild(child) {
      const existing = nativeChildren.indexOf(child)
      if (existing >= 0) nativeChildren.splice(existing, 1)
      nativeChildren.push(child)
    },

    removeChild(child) {
      const idx = nativeChildren.indexOf(child)
      if (idx >= 0) nativeChildren.splice(idx, 1)
    },

    on(event, listener) {
      let list = listeners.get(event)
      if (!list) {
        list = []
        listeners.set(event, list)
      }
      list.push(listener)
    },

    off(event, listener) {
      const list = listeners.get(event)
      if (!list) return
      const idx = list.indexOf(listener)
      if (idx >= 0) list.splice(idx, 1)
    },

    emit(event, payload) {
      // A copy, since a listener may remove itself.
      for (const fn of (listeners.get(event) ?? []).slice()) fn(payload)
    },

    addSinglePseudoClass(name) {
      pseudoClasses.add(name)
    },

    deleteSinglePseudoClass(name) {
      pseudoClasses.delete(name)
    },

    _onCssStateChange() {
      view.cssStateChanges++
    }
  }

  const native = view as unknown as NSView & TestMasonView
  setTagName(native, lower)
  return native
}

/**
 * The text of a fake view's native subtree.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.0
 */
export const textContent = (node: unknown): string => {
  if (!node || typeof node !== "object") return ""
  const n = node as Record<string, unknown>
  if (n["nodeType"] === 3) return String(n["data"] ?? "")
  const children = Array.isArray(n["nativeChildren"]) ? n["nativeChildren"] : []
  return children.map(textContent).join("")
}

/**
 * The fake views in `root`'s native subtree, `root` included, that match
 * `predicate`, depth first.
 *
 * @stability experimental
 * @category getters
 * @since 4.2.0
 */
export const find = (
  root: TestMasonView,
  predicate: (view: TestMasonView) => boolean
): Array<TestMasonView> => {
  const out: Array<TestMasonView> = []
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return
    const v = node as TestMasonView
    if (typeof v.tag !== "string") return
    if (predicate(v)) out.push(v)
    for (const child of v.nativeChildren) visit(child)
  }
  visit(root)
  return out
}
