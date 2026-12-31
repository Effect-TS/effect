/**
 * Attribute, property, and inline style application for MasonKit / NativeScript views.
 */
import type { View as NSView } from "@nativescript/core"
import { getTagName } from "./elements.ts"
import { normalizeMasonDeclaration } from "./styleValues.ts"

type MutableView = Record<string, unknown> & {
  className: string
  id: string
  visibility: string
  isEnabled: boolean
  style?: Record<string, unknown>
  addSinglePseudoClass?: (name: string) => void
  deleteSinglePseudoClass?: (name: string) => void
  _onCssStateChange?: () => void
}

/**
 * NativeScript resets a style property to its stylesheet/default value only
 * for these sentinels; assigning `undefined` leaves the old value in place.
 */
const UNSET = "unset"

const kebabToCamel = (name: string): string => name.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())

/**
 * Parses a CSS inline style string (`"color: red; gap: 12px"`) into a map of
 * property name -> raw value. Respects parentheses (e.g. `rgba(...)`, `var(...)`).
 */
export function parseInlineStyle(css: string): Map<string, string> {
  const out = new Map<string, string>()
  let start = 0
  let depth = 0
  for (let i = 0; i <= css.length; i++) {
    const ch = css[i]
    if (ch === "(") depth++
    else if (ch === ")") depth = Math.max(0, depth - 1)
    else if ((ch === ";" && depth === 0) || i === css.length) {
      const decl = css.slice(start, i).trim()
      start = i + 1
      if (!decl) continue
      const colon = decl.indexOf(":")
      if (colon <= 0) continue
      const prop = decl.slice(0, colon).trim()
      const val = decl.slice(colon + 1).trim()
      if (prop) out.set(prop, val)
    }
  }
  return out
}

/**
 * Normalizes a CSS length value from web inline style syntax for MasonKit.
 * Leaves CSS variables, percentages, keywords, and `calc(...)` intact; converts
 * simple `Npx` values to DIP numbers for NativeScript style setters that expect DIPs.
 */
function normalizeInlineStyleValue(prop: string, value: string): unknown {
  if (prop.startsWith("--")) return value
  const trimmed = normalizeMasonDeclaration(prop, value.trim()).trim()
  // MasonKit reads a unitless line-height as a multiplier of the font size.
  if (prop === "line-height") return trimmed
  if (/^-?\d+(?:\.\d+)?px$/.test(trimmed)) {
    return Number.parseFloat(trimmed)
  }
  return trimmed
}

const inlineStyles = new WeakMap<object, string>()

/**
 * Clears `props` (camelCase style keys) set from code and re-applies whatever
 * the element's current inline `style` attribute declares for them, so
 * stylesheet values show through again.
 */
export function restoreInlineProperties(rawView: NSView, props: ReadonlyArray<string>): void {
  const view = rawView as unknown as MutableView
  const style = view.style
  if (!style) return
  const declared = parseInlineStyle(inlineStyles.get(view) ?? "")
  const byKey = new Map<string, [string, string]>()
  for (const [prop, val] of declared) byKey.set(kebabToCamel(prop), [prop, val])
  for (const key of props) {
    try {
      const decl = byKey.get(key)
      style[key] = decl ? normalizeInlineStyleValue(decl[0], decl[1]) : UNSET
    } catch {
      // Ignore unsupported properties.
    }
  }
}

function applyInlineStyle(
  view: MutableView,
  value: string | undefined,
  previous: string | undefined
): void {
  const style = view.style
  if (!style) return
  if (value) inlineStyles.set(view, value)
  else inlineStyles.delete(view)

  const prevMap = previous ? parseInlineStyle(previous) : undefined
  const nextMap = value ? parseInlineStyle(value) : undefined

  if (prevMap) {
    for (const prop of prevMap.keys()) {
      if (!nextMap?.has(prop)) {
        const key = prop.startsWith("--") ? prop : kebabToCamel(prop)
        try {
          if (prop.startsWith("--") && typeof style["setProperty"] === "function") {
            ;(style["setProperty"] as (k: string, v: unknown) => void)(prop, "")
          } else {
            style[key] = UNSET
          }
        } catch {
          // Ignore unsupported inline property resets.
        }
      }
    }
  }

  if (nextMap) {
    for (const [prop, val] of nextMap) {
      const key = prop.startsWith("--") ? prop : kebabToCamel(prop)
      try {
        if (prop.startsWith("--") && typeof style["setProperty"] === "function") {
          ;(style["setProperty"] as (k: string, v: unknown) => void)(prop, val)
        } else {
          style[key] = normalizeInlineStyleValue(prop, val)
        }
      } catch {
        // Ignore unsupported CSS properties gracefully (per-declaration recovery).
      }
    }
  }
}

function setDisabledState(view: MutableView, disabled: boolean): void {
  view.isEnabled = !disabled
  view["disabled"] = disabled ? "" : undefined
  if (disabled) {
    view.addSinglePseudoClass?.("disabled")
  } else {
    view.deleteSinglePseudoClass?.("disabled")
  }
  view._onCssStateChange?.()
}

const closedPopovers = new WeakSet<MutableView>()
const hiddenViews = new WeakSet<MutableView>()
/**
 * `<input type="hidden">` renders nothing in a browser, but MasonKit has no
 * such input type and would draw a text field. It stays in the tree so forms
 * still submit its value.
 */
const hiddenInputs = new WeakSet<MutableView>()

/** Shows `view` only while it is neither `hidden`, a hidden input, nor a closed popover. */
function applyVisibility(view: MutableView): void {
  const style = view.style
  if (hiddenViews.has(view) || hiddenInputs.has(view) || closedPopovers.has(view)) {
    view.visibility = "collapse"
    if (style) {
      try {
        style["display"] = "none"
      } catch {
        // Core views without MasonKit display rely on visibility: collapse.
      }
    }
  } else if (view.visibility === "collapse") {
    view.visibility = "visible"
    restoreInlineProperties(view as unknown as NSView, ["display"])
  }
}

function setHiddenState(view: MutableView, hidden: boolean): void {
  if (hidden) hiddenViews.add(view)
  else hiddenViews.delete(view)
  applyVisibility(view)
  view["hidden"] = hidden ? "" : undefined
  view._onCssStateChange?.()
}

/**
 * `popoverOpen` on a non-`<dialog>` element: as with the browser's
 * `[popover]:not(:popover-open) { display: none }`, a closed popover is hidden.
 */
export function setPopoverOpenState(rawView: NSView, open: boolean): void {
  const view = rawView as unknown as MutableView
  if (open) closedPopovers.delete(view)
  else closedPopovers.add(view)
  view["popoverOpen"] = open
  applyVisibility(view)
  view._onCssStateChange?.()
}

const TAG_ROLES: Readonly<Record<string, string>> = {
  button: "button",
  summary: "button",
  a: "link",
  select: "button"
}

const ARIA_ROLES: Readonly<Record<string, string>> = {
  button: "button",
  link: "link",
  heading: "header",
  img: "image",
  image: "image",
  checkbox: "checkbox",
  switch: "switch",
  radio: "radioButton",
  tab: "button",
  menuitem: "button",
  option: "button",
  slider: "adjustable",
  progressbar: "progressBar",
  searchbox: "search",
  text: "staticText",
  none: "none",
  presentation: "none"
}

/**
 * Makes interactive HTML elements native accessibility elements. Returns
 * `true` when the element is a control whose label comes from its text.
 */
export function initAccessibility(rawView: NSView, tag: string): boolean {
  const view = rawView as unknown as MutableView
  const role = TAG_ROLES[tag]
  if (role !== undefined) {
    view["accessible"] = true
    view["accessibilityRole"] = role
    return true
  }
  if (tag === "img") {
    view["accessibilityRole"] = "image"
  }
  return false
}

/**
 * Applies an HTML attribute mutation (`Renderer.Host.setAttr`) to a MasonKit view.
 */
export function applyAttr(
  rawView: NSView,
  name: string,
  value: string | undefined,
  previous?: string | undefined
): void {
  const view = rawView as unknown as MutableView
  const lower = name.toLowerCase()

  switch (lower) {
    case "class": {
      view.className = value ?? ""
      return
    }
    case "id": {
      view.id = value ?? ""
      return
    }
    case "style": {
      applyInlineStyle(view, value, previous)
      return
    }
    case "hidden": {
      setHiddenState(view, value !== undefined)
      return
    }
    case "disabled": {
      setDisabledState(view, value !== undefined)
      return
    }
    case "placeholder": {
      view["placeholder"] = value ?? ""
      if ("hint" in view) view["hint"] = value ?? ""
      return
    }
    case "type": {
      view["type"] = value ?? "text"
      if (getTagName(rawView) === "input") {
        const hidden = value?.trim().toLowerCase() === "hidden"
        if (hidden !== hiddenInputs.has(view)) {
          if (hidden) hiddenInputs.add(view)
          else hiddenInputs.delete(view)
          applyVisibility(view)
        }
      }
      return
    }
    case "src": {
      view["src"] = value ?? ""
      return
    }
    case "href": {
      view["href"] = value ?? ""
      return
    }
    case "name": {
      view["name"] = value ?? ""
      return
    }
    case "aria-label": {
      view["aria-label"] = value
      view["accessibilityLabel"] = value ?? ""
      if (value !== undefined) view["accessible"] = true
      view._onCssStateChange?.()
      return
    }
    case "alt": {
      view["alt"] = value
      if (view["aria-label"] == null) view["accessibilityLabel"] = value ?? ""
      view["accessible"] = value !== undefined && value !== ""
      return
    }
    case "data-testid":
    case "data-test-id":
    case "data-test": {
      view[name] = value
      view["testID"] = value ?? ""
      view._onCssStateChange?.()
      return
    }
    case "role": {
      view["role"] = value
      const mapped = value === undefined ? undefined : ARIA_ROLES[value.trim().toLowerCase()]
      if (mapped !== undefined) {
        view["accessibilityRole"] = mapped
        if (mapped !== "none" && mapped !== "header") view["accessible"] = true
      }
      view._onCssStateChange?.()
      return
    }
    case "aria-hidden": {
      view["aria-hidden"] = value
      view["accessibilityHidden"] = value === "true"
      view._onCssStateChange?.()
      return
    }
    default: {
      // Store data-*, aria-*, role, min, max, step, etc. directly on the view
      // and notify NativeScript CSS so `[data-checked]`, `[aria-selected="true"]`,
      // `[data-state="active"]` attribute selectors immediately re-evaluate.
      view[name] = value
      if (lower !== name) view[lower] = value
      if (
        lower.startsWith("data-") ||
        lower.startsWith("aria-") ||
        lower === "role" ||
        lower === "open"
      ) {
        view._onCssStateChange?.()
      }
      return
    }
  }
}

/**
 * Applies an HTML DOM property mutation (`Renderer.Host.setProp`) to a MasonKit view.
 * Controlled properties (`value`, `checked`, `open`) are handled by `MasonHost`
 * with echo suppression before falling through here.
 */
export function applyNonControlledProp(
  rawView: NSView,
  name: string,
  value: unknown
): void {
  const view = rawView as unknown as MutableView
  switch (name) {
    case "disabled": {
      setDisabledState(view, Boolean(value))
      return
    }
    case "hidden": {
      setHiddenState(view, Boolean(value))
      return
    }
    case "textContent": {
      view["textContent"] = value == null ? "" : String(value)
      return
    }
    case "indeterminate": {
      view["indeterminate"] = Boolean(value)
      view._onCssStateChange?.()
      return
    }
    case "readOnly": {
      view["readOnly"] = Boolean(value)
      if ("editable" in view) view["editable"] = !value
      return
    }
    case "__onNativeAction": {
      const prev = view["__nsNativeActionCb"] as ((ev?: unknown) => void) | undefined
      if (prev && typeof rawView.off === "function") {
        rawView.off("click", prev)
        rawView.off("tap", prev)
      }
      if (typeof value === "function") {
        const fn = value as () => void
        const cb = () => fn()
        view["__nsNativeActionCb"] = cb
        if (typeof rawView.on === "function") {
          rawView.on("click", cb)
        }
      } else {
        view["__nsNativeActionCb"] = undefined
      }
      return
    }
    default: {
      try {
        view[name] = value
      } catch {
        // Ignore read-only properties on native wrappers.
      }
    }
  }
}
