import type * as Html from "../../html/Html.ts"
import { elementOf, listenTrees, rootOf } from "./dom.ts"
import { dragDistance, isHover, onHover, type Point } from "./interaction.ts"
import { type Box, pixelAt, remaining } from "./safeArea.ts"
import { frameOf } from "./transition.ts"

/**
 * `onHover` for a trigger that opens once the pointer rests on it. `from` is
 * where the wait for that began, or `null` while none runs: `enter` is sent
 * again, to start the wait again, once the pointer has drifted from there.
 */
export const onRest = <Msg, B extends Html.Element<Msg, any, Html.Events, any, any>>(
  builder: B & Html.Element<Msg, any, Html.Events, any, any>,
  enter: (payload: Partial<Html.PointerPayload>) => Msg | undefined,
  leave: (payload: Partial<Html.PointerPayload>) => Msg | undefined,
  from: Point | null
): B => {
  const hovered = onHover<Msg, B>(builder, enter, leave)
  return from === null
    ? hovered
    : hovered.on("pointermove", (payload) => isHover(payload) && drifted(from, payload) ? enter(payload) : undefined)
}

export const drifted = (from: Point, { x, y }: Partial<Point>): boolean =>
  x !== undefined && y !== undefined && Math.hypot(x - from.x, y - from.y) > dragDistance

export interface HoverArea {
  /** Selects the elements that open the popup. */
  readonly triggers: () => string
  /** Selects what reacts to a pointer over it and only lies in its way to the popup. The triggers by default. */
  readonly crossed?: (() => string) | undefined
  /**
   * How long the pointer may come no nearer to the popup before it counts as
   * resting on what lies under it: the time a trigger takes to open, since a
   * rest that long opens a trigger it is on.
   */
  readonly rest: () => number
  /** Whether the pointer is watched now. */
  readonly live?: (() => boolean) | undefined
  /** Receives `true` outside the area and `false` inside it. After the first report, called only when that changes. */
  readonly report: (away: boolean) => void
}

// Watches whether the pointer is in a popup's hover area: on `node`, on one
// of `triggers`, or on its way from a trigger to `node`. It is on its way while the line from
// its last place over the trigger leads to `node` and it keeps coming nearer, and
// anywhere between the two, where nothing else lies.
//
// What it crosses on that way reacts to nothing: the `pointerenter` of an element that `crossed` selects waits until
// the pointer rests or turns away, and is lost once the pointer leaves the element first.
//
// Touch is skipped, since a tap doesn't hover. Listen in `node`'s tree and
// its ancestor trees: `pointerleave` does not cross shadow boundaries, and
// outer listeners see the shadow host as the target of `pointermove`.
// Entering an iframe outside the area stops `pointermove` in this document,
// so `pointerover` on the iframe reports the exit (and its composed path sees
// iframes in open shadow roots). `pointerout` from inside records the pointer
// as inside first.
//
// The listeners stay until `signal` aborts. Returns a function that forgets the pointer.
export const watchHoverArea = (
  node: HTMLElement,
  signal: AbortSignal,
  { crossed, live = () => true, report, rest, triggers }: HoverArea
): () => void => {
  const view = node.ownerDocument.defaultView
  const frame = frameOf(view)
  let from: { readonly trigger: Element; readonly at: Box } | null = null
  let nearest = Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  let turn = 0
  let held: ReadonlyArray<PointerEvent> = []
  let over: Element | null = null
  let away: boolean | null = null
  const triggerOf = (element: Element | null) => element?.closest(triggers()) ?? null
  const inside = (target: EventTarget | null) => {
    const element = elementOf(target)
    return element !== null &&
      (node.contains(element) || triggerOf(element) !== null)
  }
  const change = (next: boolean) => {
    if (away === next) return
    away = next
    report(next)
  }
  const unwait = () => {
    clearTimeout(timer)
    turn++
    nearest = Infinity
  }
  const arrive = () => {
    unwait()
    from = null
    const late = held
    held = []
    late.forEach((event) => event.target?.dispatchEvent(new (view ?? globalThis).PointerEvent(event.type, event)))
  }
  const depart = () => {
    arrive()
    change(true)
  }
  const wait = () => {
    unwait()
    const mine = turn
    // A moving pointer reports once a frame, so a rest starts with a frame that brought no move.
    frame(() => {
      if (mine === turn) {
        timer = setTimeout(() => {
          arrive()
          if (live()) change(triggerOf(over) === null)
        }, rest())
      }
    })
  }
  const approaches = (event: PointerEvent): boolean => {
    if (from === null) return false
    const distance = remaining(
      { x: event.clientX, y: event.clientY },
      from.at,
      from.trigger.getBoundingClientRect(),
      node.getBoundingClientRect()
    )
    if (distance === null) {
      arrive()
      return false
    }
    if (distance === 0) unwait()
    else if (distance < nearest) {
      wait()
      nearest = distance
    }
    return true
  }
  const watched = (event: PointerEvent) => isHover(event) && live()
  const options = { capture: true, passive: true, signal }
  // The host hears the page in the capture phase from its container down, so what waits is stopped above it.
  const root = rootOf(node)
  const above: EventTarget = root.nodeType === 9 && view !== null ? view : root
  above.addEventListener("pointerenter", (event) => {
    const target = elementOf(event.target)
    if (
      watched(event as PointerEvent) && target !== null && target !== from?.trigger && !node.contains(target) &&
      target.matches((crossed ?? triggers)()) && approaches(event as PointerEvent)
    ) {
      event.stopPropagation()
      held = [...held, event as PointerEvent]
    }
  }, options)
  above.addEventListener("pointerleave", (event) => {
    const waiting = held.filter(({ target }) => target !== event.target)
    if (waiting.length < held.length) event.stopPropagation()
    held = waiting
  }, options)
  listenTrees(node, "pointerleave", (event) => {
    const trigger = elementOf(event.target)
    if (!watched(event) || trigger?.matches(triggers()) !== true) return
    // It moved on before any move over the trigger was heard, so it started anywhere on it.
    from ??= { trigger, at: trigger.getBoundingClientRect() }
    if (inside(event.relatedTarget)) return
    over = elementOf(event.relatedTarget)
    // A trigger that scrolls away from under a resting pointer sends no move after this.
    if (!approaches(event)) depart()
  }, options)
  listenTrees(node, "pointermove", (event) => {
    if (!watched(event)) return
    over = elementOf(event.target)
    if (node.contains(over)) {
      arrive()
      return change(false)
    }
    const trigger = triggerOf(over)
    if ((trigger === null || (from !== null && from.trigger !== trigger)) && approaches(event)) return change(false)
    if (trigger === null) return depart()
    arrive()
    from = { trigger, at: pixelAt({ x: event.clientX, y: event.clientY }) }
    change(false)
  }, options)
  listenTrees(node, "pointerout", (event) => {
    if (!watched(event)) return
    if (inside(event.target)) change(false)
    if (event.relatedTarget === null) depart()
  }, options)
  listenTrees(node, "pointerover", (event) => {
    if (!watched(event)) return
    const path = event.composedPath()
    if (elementOf(path[0] ?? null)?.localName !== "iframe") return
    if (path.some(inside)) return change(false)
    depart()
  }, options)
  signal.addEventListener("abort", arrive)
  return () => {
    arrive()
    away = null
  }
}
