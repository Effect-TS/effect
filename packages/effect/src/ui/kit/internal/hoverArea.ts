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
// Entering an iframe outside the hover area stops `pointermove` in this
// document, so `pointerout` and `pointerover` treat that destination as
// leaving the area (`pointerover`'s composed path sees iframes inside open
// shadow roots). A `pointerout` from inside the area also records that the
// pointer was inside before reporting an exit.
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
    const to = event.relatedTarget
    if (isIframe(to) && !inside(to)) return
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
    const to = event.relatedTarget
    if (to !== null && !isIframe(to)) return
    if (to !== null && inside(to)) return change(false)
    from = null
    change(true)
  }, options)
  listenTrees(node, "pointerover", (event) => {
    if (!isHover(event)) return
    const path = event.composedPath()
    if (!isIframe(path[0] ?? event.target)) return
    if (inside(event.relatedTarget)) change(false)
    if (inside(event.target) || path.some(inside)) return change(false)
    from = null
    change(true)
  }, options)
}
