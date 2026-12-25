import type * as Html from "../Html.ts"
import { nonTextInputTypes } from "./editable.ts"
import { modifiers, pointerTypeOf } from "./pointer.ts"

const HTML = "http://www.w3.org/1999/xhtml"

/**
 * The `pointerType` of a click-like event's payload. A click with `detail`
 * 0, or a pointer event with an empty `pointerType`, came from no pointer:
 * the keyboard, or a script. A pointer event reports its own type. Otherwise
 * the last `pointerdown` says which pointer it was, since a browser may
 * report a tap's `click` as a mouse's, as WebKit does. Without one, the
 * event's own type, and `"mouse"` last.
 */
const pressedWith = (
  name: string,
  event: Event,
  last: Html.PointerType | undefined
): Html.PointerType => {
  const own = pointerTypeOf(event)
  if (own === "" || (name === "click" && (event as MouseEvent).detail === 0)) {
    return ""
  }
  return (name.startsWith("pointer") ? own : last ?? own) ?? "mouse"
}

const fieldsOf = (
  form: HTMLFormElement,
  submitter: HTMLElement | null
) => {
  let data: FormData
  try {
    data = new FormData(form, submitter)
  } catch {
    data = new FormData(form)
  }
  // No prototype, so fields named `constructor` or `__proto__` are kept like any other.
  const fields: Record<string, string> = Object.create(null)
  const entries: Array<readonly [string, string]> = []
  data.forEach((value, name) => {
    if (typeof value !== "string") return
    entries.push([name, value])
    if (!Object.hasOwn(fields, name)) fields[name] = value
  })
  return { fields, entries }
}

/** The payload of `input` and `change` from `source`, the control that changed. */
const controlPayload = (
  source: globalThis.Element,
  event: Event | undefined
): unknown => {
  const control = source as HTMLInputElement
  const e = event as Partial<InputEvent> | undefined
  const composing = e?.isComposing === true
  const inputType = typeof e?.inputType === "string" ? e.inputType : ""
  const edit = { composing, inputType, ...selectionOf(control) }
  return control.localName === "input"
    ? {
      value: control.value,
      checked: control.checked === true,
      files: control.files ? Array.from(control.files) : noFiles,
      ...edit
    }
    : { value: String(control.value ?? ""), ...edit }
}

const noFiles: ReadonlyArray<File> = []

const noSelection = { selectionStart: null, selectionEnd: null }

export const isEditable = (target: EventTarget | null): boolean => {
  const element = target as HTMLElement | null
  if (element?.namespaceURI === HTML) {
    const tag = element.localName
    if (tag === "textarea" || tag === "select") return true
    if (tag === "input") {
      return !nonTextInputTypes.has((element as HTMLInputElement).type)
    }
  }
  return element?.isContentEditable === true
}

const selectionOf = (target: EventTarget | null) => {
  const field = target as HTMLInputElement | null
  const tag = (field as globalThis.Element | null)?.localName
  if (tag !== "input" && tag !== "textarea") return noSelection
  try {
    const start = field!.selectionStart
    const end = field!.selectionEnd
    return typeof start === "number" && typeof end === "number"
      ? { selectionStart: start, selectionEnd: end }
      : noSelection
  } catch {
    // Older browsers throw, rather than return `null`, for an input type without a selection.
    return noSelection
  }
}

/**
 * Snapshot clipboard data during dispatch, while it is accessible.
 * Read text and files independently so a denied read preserves the other.
 */
const pastePayload = (event: Event): Html.PastePayload => {
  const e = event as ClipboardEvent
  let text = ""
  let files = noFiles
  try {
    text = e.clipboardData?.getData("text/plain") ?? ""
  } catch {}
  try {
    files = Array.from(e.clipboardData?.files ?? noFiles)
  } catch {}
  return { text, files }
}

/**
 * Whether `target`, where focus came from or goes, is inside `element`.
 * `null`, another window or nowhere, is not. An event a script made can name
 * any event target, such as the window, and `contains` throws for one that
 * isn't a node. Only the browser can tell: a node from another realm, such as
 * an iframe's adopted into this document, fails `instanceof Node`, and an
 * object can fake `nodeType`.
 */
const containsTarget = (
  element: globalThis.Element,
  target: EventTarget | null
): boolean => {
  try {
    return element.contains(target as globalThis.Node | null)
  } catch {
    return false
  }
}

export const isDisabled = (target: EventTarget | null): boolean =>
  typeof (target as globalThis.Element | null)?.matches === "function" &&
  (target as globalThis.Element).matches(":disabled")

// A window that loses focus sends `blur` to the element that has it and keeps it as the document's active one, and
// `focus` again once the window is back. Nobody moved focus then.
let left: EventTarget | null = null
const leaves = (target: EventTarget | null): void => {
  left = target !== null && (target as Partial<globalThis.Element>).ownerDocument?.activeElement === target
    ? target
    : null
}
const returns = (target: EventTarget | null): boolean => {
  const same = target !== null && left === target
  left = null
  return same
}

const isFocusVisible = (target: EventTarget | null): boolean => {
  if (typeof (target as globalThis.Element | null)?.matches !== "function") {
    return true
  }
  try {
    return (target as globalThis.Element).matches(":focus-visible")
  } catch {
    return true
  }
}

const fieldOf = (
  target: EventTarget | null,
  element: globalThis.Element
) =>
  (target !== null && "value" in (target as object)
    ? target
    : element) as HTMLInputElement

interface Press {
  // The elements it went down in, kept since any of them can leave the document before the release.
  readonly path: ReadonlyArray<EventTarget>
  readonly composing: boolean
}

// The keys held down, by `keyId`.
const presses = new Map<string, Press>()
// Cache the press after releasing the key so all listeners of the event agree.
const released = new WeakMap<Event, Press>()

// Safari reports the key that ends a composition with `isComposing` false and `keyCode` 229.
const isComposingKey = (event: KeyboardEvent): boolean =>
  event.isComposing === true ||
  (event as { readonly keyCode?: number }).keyCode === 229

// Virtual keyboards and injected events can leave `code` empty. A named `key` such as Enter then identifies
// the key, unlike a character, which can change with Shift before the release, or a composing key.
const keyId = (event: KeyboardEvent): string =>
  event.code || (event.key?.length > 1 && !isComposingKey(event) ? event.key : "")

// Observe releases outside the host too, since focus can move while a key is held.
// Window blur clears held keys whose releases may occur in another window or frame.
let watched: Window | null = null
const watch = (view: Window | null): void => {
  if (view === watched) return
  watched?.removeEventListener("keyup", noteKey, true)
  watched?.removeEventListener("blur", forgetKeys)
  view?.addEventListener("keyup", noteKey, true)
  view?.addEventListener("blur", forgetKeys)
  watched = view
}
const forgetKeys = (): void => {
  presses.clear()
  watch(null)
}

/**
 * Remembers where each held key was pressed, and whether it was composing, for
 * the payload of its keyup: focus can move and a composition can end in between.
 * Call for both keydown and keyup before reading the event payload.
 */
export const noteKey = (event: Event): void => {
  const e = event as KeyboardEvent
  const id = keyId(e)
  if (!id) return
  const press = presses.get(id)
  if (e.type === "keydown") {
    const composing = isComposingKey(e)
    // Auto-repeat still belongs to the press, even after focus moves or the composition ends.
    if (e.repeat && !composing) return
    const target = event.target as Node
    watch((target.ownerDocument ?? target as Document).defaultView ?? null)
    presses.set(id, {
      path: e.repeat && press !== undefined ? press.path : event.composedPath(),
      composing
    })
  } else if (press !== undefined) {
    released.set(event, press)
    presses.delete(id)
    if (presses.size === 0) watch(null)
  }
}

/**
 * Builds the payload a handler gets: plain data, read from the event and the
 * elements involved.
 */
export const payloadOf = (
  name: string,
  event: Event,
  target: EventTarget | null,
  element: globalThis.Element,
  pointer: Html.PointerType | undefined
): unknown => {
  switch (name) {
    case "click":
    case "dblclick":
    case "contextmenu":
    case "mousedown":
    case "mouseup":
    case "pointerdown":
    case "pointermove":
    case "pointerup":
    case "pointercancel":
    case "pointerenter":
    case "pointerleave": {
      const e = event as PointerEvent
      const payload = {
        button: e.button ?? 0,
        x: e.clientX ?? 0,
        y: e.clientY ?? 0,
        ...modifiers(event),
        pointerId: e.pointerId ?? -1,
        pointerType: pressedWith(name, event, pointer)
      }
      if (name === "contextmenu" || name.startsWith("pointer")) return payload
      // A `CustomEvent` of the same name carries any `detail`, and a plain `Event` none.
      return { ...payload, clickCount: typeof e.detail === "number" ? e.detail : 0 }
    }
    case "keydown":
    case "keyup": {
      const e = event as KeyboardEvent
      const press = released.get(event)
      return {
        key: e.key ?? "",
        code: e.code ?? "",
        ...modifiers(event),
        composing: isComposingKey(e) || press?.composing === true,
        repeat: e.repeat === true,
        pressedElsewhere: name === "keyup" && keyId(e) !== "" &&
          !press?.path.some((node) => node === element || node === target),
        editable: isEditable(event.composedPath()[0] ?? target),
        ...selectionOf(target)
      }
    }
    case "input":
    case "change":
      return controlPayload(fieldOf(target, element), event)
    case "compositionend":
      return { value: String(fieldOf(target, element).value ?? "") }
    case "selectionchange":
      return selectionOf(element)
    case "paste":
      return pastePayload(event)
    case "submit": {
      const form = (element.localName === "form" ? element : target) as HTMLFormElement
      return fieldsOf(form, (event as SubmitEvent).submitter ?? null)
    }
    case "toggle": {
      const e = event as Partial<ToggleEvent>
      // A popover's state is its own; a `details` or `dialog` reads `open`, with states derived where the
      // browser has no `ToggleEvent`.
      const open = element.hasAttribute("popover")
        ? e.newState === "open"
        : (element as HTMLDetailsElement).open === true
      const newState = e.newState === "open" || e.newState === "closed"
        ? e.newState
        : open
        ? "open"
        : "closed"
      const oldState = e.oldState === "open" || e.oldState === "closed"
        ? e.oldState
        : newState === "open"
        ? "closed"
        : "open"
      return { open, newState, oldState }
    }
    case "close":
      return { returnValue: (element as HTMLDialogElement).returnValue ?? "" }
    case "cancel":
      return { cancelable: event.cancelable }
    case "scroll":
      return { top: element.scrollTop, left: element.scrollLeft }
    case "focus":
      return { focusVisible: !returns(target) && isFocusVisible(target) }
    case "blur":
      leaves(target)
      // A window listener's `blur` has no element that lost focus.
      return target === element ? { disabled: isDisabled(target) } : {}
    case "focusin":
      return {
        within: containsTarget(element, (event as FocusEvent).relatedTarget)
      }
    case "focusout":
      return {
        within: containsTarget(element, (event as FocusEvent).relatedTarget),
        disabled: isDisabled(target)
      }
    default:
      return {}
  }
}

export interface FieldState {
  readonly value: string
  readonly start: number
  readonly end: number
  readonly direction: "forward" | "backward" | "none"
}

export const fieldStateOf = (
  target: EventTarget | null
): FieldState | undefined => {
  const { selectionEnd, selectionStart } = selectionOf(target)
  if (selectionStart === null || selectionEnd === null) return undefined
  const field = target as HTMLInputElement
  return {
    value: field.value,
    start: selectionStart,
    end: selectionEnd,
    direction: field.selectionDirection ?? "none"
  }
}

export const offsetIn = (
  current: string,
  next: string,
  offset: number
): number => {
  const max = Math.min(current.length, next.length)
  let prefix = 0
  while (
    prefix < max && current.charCodeAt(prefix) === next.charCodeAt(prefix)
  ) prefix++
  if (offset <= prefix) return offset
  let suffix = 0
  while (
    suffix < max - prefix &&
    current.charCodeAt(current.length - 1 - suffix) ===
      next.charCodeAt(next.length - 1 - suffix)
  ) suffix++
  const fromEnd = current.length - offset
  return fromEnd <= suffix
    ? next.length - fromEnd
    : Math.min(offset, next.length - suffix)
}
