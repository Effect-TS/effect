import { flag, withStyle } from "./attributes.ts"
import { activeOf, isHTMLElement } from "./dom.ts"

const kept = new Set<HTMLElement>()
// The trigger each popup was last shown from, once the browser took it.
const sources = new WeakMap<HTMLElement, HTMLElement>()
// Whether the browser reads `source`, once a popup shows from a trigger.
let takesSource: boolean | undefined

// Showing a popover from its trigger puts it just after the trigger in Tab
// order. The browser then takes every step, also into closed shadow roots.
const show = (element: HTMLElement, source: HTMLElement | undefined): void => {
  if (source === undefined) return element.showPopover()
  let read = false
  element.showPopover({
    get source() {
      read = true
      return source
    }
  })
  takesSource = read
  if (read) sources.set(element, source)
}

const showing = (element: HTMLElement): boolean => {
  try {
    return element.matches(":popover-open")
  } catch {
    return false
  }
}

export const keepOnTop = (element: HTMLElement): () => void => {
  kept.add(element)
  return () => {
    kept.delete(element)
  }
}

export const inKept = (target: Node): boolean => {
  for (const element of kept) if (element.contains(target)) return true
  return false
}

export const raiseAbove = (shown: Element): void => {
  // A popup drawn in place isn't in the top layer.
  if (!shown.hasAttribute("popover")) return
  for (const element of kept) {
    if (
      element.contains(shown) || shown.contains(element) || !showing(element)
    ) continue
    // Showing it again puts it last in the top layer, above `shown`. In one
    // task it keeps its animations and focus.
    const source = sources.get(element)
    element.hidePopover()
    show(element, source)
  }
}

// Whether Tab order puts `popup` just after `trigger` without script.
export const followsTrigger = (popup: HTMLElement, trigger: HTMLElement | null): trigger is HTMLElement =>
  trigger !== null && showing(popup) && sources.get(popup) === trigger

// Shows a top-layer popup again from its trigger, keeping its focus and the
// kept layers above it, each time it shows. Call the result when the trigger
// changes. `trigger` returns null to leave the popup as it is, such as when
// another layer is above it. Browsers without `source` keep the popup where
// it is in Tab order.
export const showFrom = (
  popup: HTMLElement,
  trigger: () => HTMLElement | null,
  signal: AbortSignal
): () => void => {
  const link = () => {
    const source = trigger()
    if (
      signal.aborted || source === null || takesSource === false ||
      !showing(popup) || sources.get(popup) === source
    ) return
    const focused = activeOf(popup.ownerDocument)
    popup.hidePopover()
    show(popup, source)
    raiseAbove(popup)
    // Showing again focuses an `autofocus` field.
    if (isHTMLElement(focused) && activeOf(popup.ownerDocument) !== focused) {
      focused.focus({ preventScroll: true })
    }
  }
  if (!popup.hasAttribute("popover")) return link
  popup.addEventListener("beforetoggle", (event) => {
    if ((event as ToggleEvent).newState === "open") queueMicrotask(link)
    else sources.delete(popup)
  }, { signal })
  link()
  return link
}

// A view transition can delay showing the portal until after its mount starts.
// Raise kept elements only after the portal enters the top layer.
export const raiseAboveShown = (shown: Element, signal: AbortSignal): void => {
  if (!shown.hasAttribute("popover")) return
  if (showing(shown as HTMLElement)) return raiseAbove(shown)
  const opens = (event: Event) => {
    if ((event as ToggleEvent).newState !== "open") return
    shown.removeEventListener("beforetoggle", opens)
    queueMicrotask(() => raiseAbove(shown))
  }
  shown.addEventListener("beforetoggle", opens, { signal })
}

const boxReset =
  "max-width:none;max-height:none;margin:0;padding:0;border:0;overflow:visible;background:transparent;color:inherit"

export const portalBox = "position:fixed;inset:0;width:0;height:0;" + boxReset

// Viewport width gives unstyled popups a width; zero height prevents the
// portal from intercepting presses outside the popup.
export const dialogBox = "position:fixed;inset:0;width:auto;height:0;" +
  boxReset

// Distinguish kit portals from the consumer's own <dialog> elements.
export const dialogPortal = "[data-dialog-portal]"

export const atDocumentOrigin = "position:absolute;inset:0 auto auto 0"

// A popup in the top layer is a manual popover. One drawn in place, with
// `topLayer: false`, is an ordinary element, `hidden` while it doesn't show.
export const layered = <
  B extends {
    readonly attr: (name: string, value: string | undefined) => B
    readonly popover: (mode: "manual", open: boolean) => B
  }
>(builder: B, topLayer: boolean, shown: boolean): B =>
  topLayer
    ? builder.popover("manual", shown)
    : builder.attr("hidden", flag(!shown))

// The box of a portal drawn in place: no box of its own, and no containing
// block, so what it holds is laid out and positioned against the element
// the view put it in.
const inPlaceBox = "position:static;inset:auto;width:auto;height:auto;" +
  boxReset

// Apply box defaults first so consumers can override sizing. Keep document-origin
// placement last: absolute popup coordinates depend on the portal's origin.
export const portalStyle = (
  consumer: string | undefined,
  topLayer: boolean,
  topLayerBox: string,
  positionMethod?: string
): string => {
  const box = topLayer ? topLayerBox : inPlaceBox
  const style = consumer === undefined || consumer.trim() === ""
    ? box
    : box + ";" + consumer
  return topLayer && positionMethod === "absolute"
    ? withStyle(style, atDocumentOrigin)
    : style
}
