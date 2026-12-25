import { focusVisible, focusWith, perDocument, safeRing, within } from "./dom.ts"
import { onPressClick, trackComposing } from "./interaction.ts"
import { isAndroid } from "./platform.ts"
import { frameOf } from "./transition.ts"

// What a layer can take: a reason to dismiss it, or the focus, which a
// dialog keeps inside it with Tab and moves into it as it opens.
export type Claim =
  | "escape-key"
  | "outside-press"
  | "focus-out"
  | "close-watcher"
  | "focus"

type CloseWatcher = EventTarget & { readonly destroy: () => void }

export interface Layer {
  readonly node: HTMLElement
  readonly open: () => boolean
  readonly takes: (claim: Claim) => boolean
  readonly cancelled: () => void
  // Takes Escape only, so a dialog doesn't count focus in it as in a layer.
  readonly escapeOnly?: true
  // Leaves Escape held with Alt, Ctrl or Meta to the page.
  readonly plain?: boolean | undefined
}

// A popup that isn't a layer but closes on a press outside it, such as a select's.
export interface Popup {
  readonly node: Element
  // Whether it is open and the `pointerdown` lands outside it.
  readonly takes: (press: Event) => boolean
}

export interface Stack {
  readonly document: Document
  readonly layers: Array<Layer>
  readonly popups: Array<Popup>
  watched: { readonly layer: Layer; readonly watcher: CloseWatcher } | undefined
  pressed: PointerEvent | undefined
}

export const stackOf = perDocument((document): Stack => ({
  document,
  layers: [],
  popups: [],
  watched: undefined,
  pressed: undefined
}))

// Calls `ended` once the press's click and its handlers have run, or none came.
export const throughClick = (
  document: Document,
  press: PointerEvent,
  ended: () => void,
  clicked?: (click: MouseEvent) => void
): void =>
  onPressClick(document, press, (click, end) => {
    // A label forwards its click to its field, so a tap can click twice.
    clicked?.(click)
    clicked = undefined
    setTimeout(end, 0)
  }, ended)

// Suppress focus-out requests through the outside press's click, even if
// the dismissed layer has unmounted. Click handlers can also move focus.
export const claimPress = (
  stack: Stack,
  press: PointerEvent,
  clicked?: (click: MouseEvent) => void
): void => {
  stack.pressed = press
  throughClick(stack.document, press, () => {
    if (stack.pressed === press) stack.pressed = undefined
  }, clicked)
}

let handing = 0

// Focus the kit moves itself, which doesn't count as focus leaving a layer.
export const handOff = (
  element: HTMLElement | null | undefined,
  visible?: boolean
): void => {
  if (element == null) return
  const ring = safeRing(element, visible)
  handing++
  try {
    // Blur first: refocusing an already focused element cannot clear its autofocus ring.
    if (ring === false && element.matches(":focus") && focusVisible(element)) {
      element.blur()
    }
    focusWith(element, ring)
  } finally {
    handing--
  }
}

const topOf = (stack: Stack, claim: Claim): Layer | undefined =>
  claim === "focus-out" && (handing > 0 || stack.pressed !== undefined)
    ? undefined
    : stack.layers.reduce<Layer | undefined>(
      (top, layer) =>
        !layer.open() || !layer.takes(claim)
          ? top
          : top === undefined || top.node.contains(layer.node) ||
              !layer.node.contains(top.node)
          ? layer
          : top,
      undefined
    )

const taking = new WeakMap<Event, ReadonlyArray<Popup>>()

// Whether an open popup inside `node` takes the `pointerdown`, decided once per event.
// This goes by nesting, not by mount order: a select mounts before it opens,
// and an unrelated drawer that ignores presses must not keep it open.
export const popupTakes = (
  stack: Stack,
  node: Element,
  press: Event
): boolean => {
  let popups = taking.get(press)
  if (popups === undefined) {
    taking.set(press, popups = stack.popups.filter((popup) => popup.takes(press)))
  }
  return popups.some((popup) => popup.node !== node && within(node, popup.node))
}

const decided = new WeakMap<Event, Layer | undefined>()

// Decided once per event, which asks for one claim, so a layer that closes
// while the event runs doesn't hand it on to the one below. A press that a
// popup inside the top layer takes reaches no layer. A click goes where its
// claimed press went, also one that a click handler sends to another element,
// but a click without a press, such as the keyboard's, never goes to a popup.
export const topFor = (
  stack: Stack,
  claim: Claim,
  event?: Event
): Layer | undefined => {
  if (event === undefined) return topOf(stack, claim)
  const pressed = event.type === "pointerdown"
  if (claim === "outside-press" && !pressed && stack.pressed !== undefined) {
    return decided.get(stack.pressed)
  }
  if (!decided.has(event)) {
    const top = topOf(stack, claim)
    decided.set(
      event,
      top !== undefined && claim === "outside-press" && pressed &&
        popupTakes(stack, top.node, event)
        ? undefined
        : top
    )
  }
  return decided.get(event)
}

// Android's back gesture. Elsewhere a `CloseWatcher` would also take Escape.
const watch = (stack: Stack, layer: Layer): CloseWatcher | undefined => {
  const view = stack.document.defaultView
  const Watcher = isAndroid(view)
    ? (view as Window & { readonly CloseWatcher?: new() => CloseWatcher })
      .CloseWatcher
    : undefined
  if (Watcher === undefined) return undefined
  const watcher = new Watcher()
  watcher.addEventListener("cancel", (event) => {
    if (event.cancelable) event.preventDefault()
    layer.cancelled()
  })
  watcher.addEventListener("close", () => {
    if (stack.watched?.watcher !== watcher) return
    stack.watched = undefined
    frameOf(view)(() => rewatch(stack))
  })
  return watcher
}

export const rewatch = (stack: Stack): void => {
  const top = topOf(stack, "close-watcher")
  if (stack.watched?.layer === top) return
  stack.watched?.watcher.destroy()
  const watcher = top && watch(stack, top)
  stack.watched = top !== undefined && watcher !== undefined
    ? { layer: top, watcher }
    : undefined
}

export const join = (stack: Stack, layer: Layer, signal: AbortSignal): void => {
  stack.layers.push(layer)
  rewatch(stack)
  signal.addEventListener("abort", () => {
    stack.layers.splice(stack.layers.indexOf(layer), 1)
    rewatch(stack)
  })
}

export const listenEscape = (
  stack: Stack,
  layer: Layer,
  signal: AbortSignal,
  pressed: () => void
): void => {
  const composing = trackComposing(stack.document, signal)
  stack.document.addEventListener("keydown", (event) => {
    if (
      event.key !== "Escape" || event.defaultPrevented || composing(event) ||
      (layer.plain && (event.altKey || event.ctrlKey || event.metaKey)) ||
      topFor(stack, "escape-key", event) !== layer
    ) return
    event.preventDefault()
    pressed()
  }, { signal })
}

// An Escape-only layer, such as a tooltip's. It never takes a close watcher,
// so it skips `join` to keep that code out of the bundle.
export const joinEscape = (
  node: HTMLElement,
  signal: AbortSignal,
  pressed: () => void,
  open: () => boolean = () => true,
  plain?: boolean
): void => {
  const stack = stackOf(node.ownerDocument)
  const layer: Layer = {
    node,
    open,
    takes: (claim) => claim === "escape-key",
    cancelled: () => {},
    escapeOnly: true,
    plain
  }
  stack.layers.push(layer)
  signal.addEventListener("abort", () => {
    stack.layers.splice(stack.layers.indexOf(layer), 1)
  })
  listenEscape(stack, layer, signal, pressed)
}
