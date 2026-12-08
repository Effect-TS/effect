import { elementOf, listenTrees } from "./dom.ts"
import { isHover } from "./interaction.ts"
import { inSafeArea, type Point } from "./safeArea.ts"

// Watches whether the pointer is in a popup's hover area: on `node`, on an
// element that matches `triggers`, or in the triangle between the point
// where it left a trigger and `node`. Fast moves can report a departure
// point outside the trigger, so the point is clamped to the trigger's box.
// `report` receives `true` outside the area and `false` inside it. After
// the first report, it is called only when that value changes.
// Touch is skipped, since a tap doesn't hover. Listen in `node`'s tree and
// its ancestor trees: `pointerleave` does not cross shadow boundaries, and
// outer listeners see the shadow host as the target of `pointermove`.
// Entering an iframe outside the area stops `pointermove` in this document,
// so `pointerover` on the iframe reports the exit. It fires after the
// trigger's `pointerleave`, and its composed path finds iframes in open
// shadow roots. A pointer coming from inside the area counts as inside first.
// The listeners stay until `signal` aborts.
export const watchHoverArea = (
  node: HTMLElement,
  signal: AbortSignal,
  triggers: () => string,
  report: (away: boolean) => void
): void => {
  let from: Point | null = null
  let away: boolean | null = null
  const inside = (target: EventTarget | null) => {
    const element = elementOf(target)
    return element !== null &&
      (node.contains(element) || element.closest(triggers()) !== null)
  }
  const isIframe = (target: EventTarget | null) => elementOf(target)?.localName === "iframe"
  const change = (next: boolean) => {
    if (away === next) return
    away = next
    report(next)
  }
  const options = { capture: true, passive: true, signal }
  listenTrees(node, "pointerleave", (event) => {
    if (!isHover(event)) return
    const trigger = elementOf(event.target)
    if (trigger?.matches(triggers()) !== true) return
    const box = trigger.getBoundingClientRect()
    from = {
      x: Math.min(Math.max(event.clientX, box.left), box.right),
      y: Math.min(Math.max(event.clientY, box.top), box.bottom)
    }
  }, options)
  listenTrees(node, "pointermove", (event) => {
    if (!isHover(event)) return
    if (inside(event.target)) return change(false)
    const point = { x: event.clientX, y: event.clientY }
    if (
      from !== null && inSafeArea(point, from, node.getBoundingClientRect())
    ) {
      return change(false)
    }
    from = null
    change(true)
  }, options)
  listenTrees(node, "pointerout", (event) => {
    if (!isHover(event)) return
    if (inside(event.target)) change(false)
    if (event.relatedTarget !== null) return
    from = null
    change(true)
  }, options)
  listenTrees(node, "pointerover", (event) => {
    if (!isHover(event)) return
    const path = event.composedPath()
    if (!isIframe(path[0] ?? null)) return
    if (path.some(inside)) return change(false)
    if (inside(event.relatedTarget)) change(false)
    from = null
    change(true)
  }, options)
}
