import { flag, withStyle } from "./attributes.ts"

const kept = new Set<HTMLElement>()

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
    element.hidePopover()
    element.showPopover()
  }
}

// A view transition can delay showing the portal, and a new source shows it
// again. Raise kept elements each time it enters the top layer.
export const raiseAboveShown = (shown: Element, signal: AbortSignal): void => {
  if (!shown.hasAttribute("popover")) return
  if (showing(shown as HTMLElement)) raiseAbove(shown)
  shown.addEventListener("beforetoggle", (event) => {
    if ((event as ToggleEvent).newState === "open") queueMicrotask(() => raiseAbove(shown))
  }, { signal })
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

// On the portal of a popover, which leaves a hole for its trigger while it is modal.
export const leavesTrigger = "data-dialog-leaves-trigger"

export const atDocumentOrigin = "position:absolute;inset:0 auto auto 0"

// A popup in the top layer is a manual popover, shown from `source`, an id.
// One drawn in place, with `topLayer: false`, is an ordinary element,
// `hidden` while it doesn't show.
export const layered = <
  B extends {
    readonly attr: (name: string, value: string | undefined) => B
    readonly popover: (
      mode: "manual",
      open: boolean,
      options?: { readonly source?: string | undefined }
    ) => B
  }
>(builder: B, topLayer: boolean, shown: boolean, source?: string): B =>
  topLayer
    ? builder.popover("manual", shown, { source })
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
