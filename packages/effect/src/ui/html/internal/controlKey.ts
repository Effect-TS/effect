/**
 * Whether the focused element uses a key itself, for the `controlKey` of a
 * document key payload. The browser host and the test tools share it, each
 * reading roles from its own nodes.
 *
 * @internal
 */
import { nonTextInputTypes } from "./editable.ts"

// Roles that Space and Enter activate.
const activated: ReadonlySet<string | undefined> = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem"
])

// Roles whose arrow, Home, End and page keys move focus or a value.
const navigated: ReadonlySet<string | undefined> = new Set([
  "radiogroup",
  "radio",
  "tablist",
  "toolbar",
  "listbox",
  "menu",
  "menubar",
  "grid",
  "treegrid",
  "tree",
  "slider",
  "spinbutton"
])

const navigation = /^(?:Arrow(?:Up|Down|Left|Right)|Home|End|Page(?:Up|Down))$/

/**
 * An element's `role` attribute, or else the role its tag gives the controls
 * that take keys. `type` is read for an `input` only.
 *
 * @internal
 */
export const roleOf = (
  tag: string | undefined,
  role: string | null | undefined,
  type: string | undefined,
  href: boolean
): string | undefined =>
  role ?? (tag === "button" || tag === "summary"
    ? "button"
    : tag === "a" && href
    ? "link"
    : tag === "input" && nonTextInputTypes.has(type!)
    ? type === "range" ? "slider" : type === "checkbox" || type === "radio" ? type : "button"
    : undefined)

/**
 * Whether `key` belongs to the control focused at `path[0]`: Space or Enter
 * on one it activates, or a navigation key inside a composite widget.
 *
 * @internal
 */
export const usesKey = <N>(
  key: string,
  path: ReadonlyArray<N>,
  role: (node: N) => string | undefined
): boolean =>
  key === " " || key === "Enter"
    ? path.length > 0 && activated.has(role(path[0]!))
    : navigation.test(key) && path.some((node) => navigated.has(role(node)))
