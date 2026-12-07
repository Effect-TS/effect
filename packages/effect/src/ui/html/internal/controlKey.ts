/**
 * Whether the focused element uses a key itself, for the `controlKey` of a
 * document key payload. The browser host and the test tools share it, each
 * reading its own nodes.
 *
 * @internal
 */
import { nonTextInputTypes } from "./editable.ts"

/**
 * Marks a kit widget whose arrow, Home, End and page keys move focus though
 * its role isn't a composite one, such as a `ToggleGroup`'s `role="group"`.
 *
 * @internal
 */
export const composite = "data-composite"

/**
 * How a host reads a node: its tag, and an attribute, `null` or `undefined`
 * when absent.
 *
 * @internal
 */
export interface Reader<N> {
  readonly tag: (node: N) => string | undefined
  readonly attr: (node: N, name: string) => string | null | undefined
}

type Roles = ReadonlySet<string | null | undefined>

// Roles that Space and Enter activate.
const activated: Roles = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "option",
  "combobox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem"
])

// Roles whose arrow, Home, End and page keys move focus or a value.
const navigated: Roles = new Set([
  "radiogroup",
  "radio",
  "combobox",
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

// The role of the native control a tag makes, which keeps its keys whatever its `role`.
const nativeRole = <N>(node: N, read: Reader<N>): string | undefined => {
  const tag = read.tag(node)
  if (tag === "button" || tag === "summary") return "button"
  if (tag === "a") return read.attr(node, "href") == null ? undefined : "link"
  if (tag !== "input") return undefined
  const type = read.attr(node, "type")?.toLowerCase() ?? "text"
  return !nonTextInputTypes.has(type)
    ? undefined
    : type === "range"
    ? "slider"
    : type === "checkbox" || type === "radio"
    ? type
    : "button"
}

// The first token of `role` is the element's role, as `HtmlLocator` reads it.
const hasRole = <N>(node: N, read: Reader<N>, roles: Roles): boolean =>
  roles.has(/\S+/.exec(read.attr(node, "role") ?? "")?.[0]) ||
  roles.has(nativeRole(node, read))

/**
 * Whether `key` belongs to the control focused at `path[0]`: Space or Enter
 * on one it activates, or a navigation key inside a composite widget or one
 * marked {@link composite}.
 *
 * @internal
 */
export const usesKey = <N>(
  key: string,
  path: ReadonlyArray<N>,
  read: Reader<N>
): boolean =>
  key === " " || key === "Enter"
    ? path.length > 0 && hasRole(path[0]!, read, activated)
    : navigation.test(key) &&
      path.some((node) => read.attr(node, composite) != null || hasRole(node, read, navigated))
