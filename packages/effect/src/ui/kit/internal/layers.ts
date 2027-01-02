import { focusVisible, focusWith, perDocument, safeRing } from "./dom.ts"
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
  readonly takes: (claim: Claim, event?: Event) => boolean
  readonly cancelled: () => void
  // Takes only Escape or a press outside, so a dialog doesn't count focus in
  // it as in a layer.
  readonly light?: true
  // Leaves Escape held with Alt, Ctrl or Meta to the page.
  readonly plain?: boolean | undefined
}

export interface Stack {
  readonly document: Document
  readonly layers: Array<Layer>
  watched: { readonly layer: Layer; readonly watcher: CloseWatcher } | undefined
  pressed: PointerEvent | undefined
}

export const stackOf = perDocument((document): Stack => ({
  document,
  layers: [],
  watched: undefined,
  pressed: undefined
}))

// Suppress focus-out requests through the outside press's click, even if
// the dismissed layer has unmounted. Click handlers can also move focus. The
// signal aborts after that click.
export const claimPress = (
  stack: Stack,
  press: PointerEvent,
  clicked?: (click: MouseEvent) => void
): AbortSignal => {
  stack.pressed = press
  return onPressClick(stack.document, press, (click, end) => {
    // A label forwards its click to its field, so a tap can click twice.
    clicked?.(click)
    clicked = undefined
    setTimeout(end, 0)
  }, () => {
    if (stack.pressed === press) stack.pressed = undefined
  })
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

const topOf = (stack: Stack, claim: Claim, event?: Event): Layer | undefined =>
  claim === "focus-out" && (handing > 0 || stack.pressed !== undefined)
    ? undefined
    : stack.layers.reduce<Layer | undefined>(
      (top, layer) =>
        !layer.open() || !layer.takes(claim, event)
          ? top
          : top === undefined || top.node.contains(layer.node) ||
              !layer.node.contains(top.node)
          ? layer
          : top,
      undefined
    )

const decided = new WeakMap<Event, Layer | undefined>()

// Decided once per event, which asks for one claim, so a layer that closes
// while the event runs doesn't hand it on to the one below.
export const topFor = (
  stack: Stack,
  claim: Claim,
  event?: Event
): Layer | undefined => {
  if (event === undefined) return topOf(stack, claim)
  if (!decided.has(event)) decided.set(event, topOf(stack, claim, event))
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

// A light layer never takes a close watcher, so it skips `join` to keep that
// code out of the bundle.
export const joinLight = (stack: Stack, layer: Layer, signal: AbortSignal): void => {
  stack.layers.push(layer)
  signal.addEventListener("abort", () => {
    stack.layers.splice(stack.layers.indexOf(layer), 1)
  })
}

// A layer that takes Escape only, such as a tooltip's.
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
    light: true,
    plain
  }
  joinLight(stack, layer, signal)
  listenEscape(stack, layer, signal, pressed)
}
