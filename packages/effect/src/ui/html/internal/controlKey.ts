/**
 * Whether the focused element uses a key itself, for the `controlKey` of a
 * document key payload. The browser host and the test tools share it, each
 * reading roles from its own nodes.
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

type Roles = ReadonlyArray<string | null | undefined>

// Roles that Space and Enter activate.
const activated: ReadonlySet<string | null | undefined> = new Set([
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
const navigated: ReadonlySet<string | null | undefined> = new Set([
  composite,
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

/**
 * The roles that decide which keys an element takes: its `role` attribute,
 * the role of the native control its tag makes, since a `<button>` keeps
 * Space whatever its `role`, and {@link composite} when it is marked. `type`
 * is read for an `input` only.
 *
 * @internal
 */
export const rolesOf = (
  tag: string | undefined,
  role: string | null | undefined,
  type: string | undefined,
  href: boolean,
  marked: boolean
): Roles => [
  role,
  tag === "button" || tag === "summary"
    ? "button"
    : tag === "a" && href
    ? "link"
    : tag === "input" && nonTextInputTypes.has(type!)
    ? type === "range" ? "slider" : type === "checkbox" || type === "radio" ? type : "button"
    : undefined,
  marked ? composite : undefined
]

/**
 * Whether `key` belongs to the control focused at `path[0]`: Space or Enter
 * on one it activates, or a navigation key inside a composite widget.
 *
 * @internal
 */
export const usesKey = <N>(
  key: string,
  path: ReadonlyArray<N>,
  roles: (node: N) => Roles
): boolean =>
  key === " " || key === "Enter"
    ? path.length > 0 && roles(path[0]!).some((role) => activated.has(role))
    : navigation.test(key) &&
      path.some((node) => roles(node).some((role) => navigated.has(role)))
