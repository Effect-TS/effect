import * as Schema from "../../../Schema.ts"
import type * as Html from "../../html/Html.ts"
import { elementOf, isHTMLElement } from "./dom.ts"

export const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number })

export type Point = typeof Point.Type

export const pointOf = ({ x, y }: Partial<Point>): Point | null => x === undefined || y === undefined ? null : { x, y }

/**
 * Whether a pointer event hovers: a mouse or pen does. A touch doesn't, since
 * it enters and leaves with each tap.
 */
export const isHover = (
  { pointerType }: { readonly pointerType?: string | undefined }
): boolean => pointerType !== "touch"

export type Handles<Msg> = Html.Element<Msg, any, Html.Events, any, any>

type HoverHandler<Msg> =
  | Msg
  | ((payload: Partial<Html.PointerPayload>) => Msg | undefined)

const ignoringTouch = <Msg>(handler: HoverHandler<Msg>) => (payload: Partial<Html.PointerPayload>): Msg | undefined =>
  !isHover(payload)
    ? undefined
    : typeof handler === "function"
    ? (handler as (payload: unknown) => Msg | undefined)(payload)
    : handler

/** Sends `enter` and `leave` as a mouse or pen enters and leaves `builder`. */
export const onHover = <Msg, B extends Handles<Msg>>(
  builder: B & Handles<Msg>,
  enter: NoInfer<HoverHandler<Msg>>,
  leave: NoInfer<HoverHandler<Msg>>
): B =>
  builder.on("pointerenter", ignoringTouch(enter)).on(
    "pointerleave",
    ignoringTouch(leave)
  )

/**
 * Calls `moved` when a non-touch `pointermove` changes position within `node`,
 * until `signal` aborts. Entry records the position without calling `moved`,
 * so layout changes under a stationary pointer do not count as movement. A
 * move that enters `node` has the entry's position, so its `movementX` and
 * `movementY` tell it apart.
 */
export const watchPointerMoves = (
  node: HTMLElement,
  signal: AbortSignal,
  moved: (event: PointerEvent) => void
): void => {
  let last: Point | null = null
  const options = { passive: true, signal }
  node.addEventListener("pointerover", (event) => {
    if (!isHover(event)) return
    const from = elementOf(event.relatedTarget)
    if (last === null || from === null || !node.contains(from)) {
      last = { x: event.clientX, y: event.clientY }
    }
  }, options)
  node.addEventListener("pointermove", (event) => {
    if (!isHover(event)) return
    const x = event.clientX
    const y = event.clientY
    const changed = event.movementX !== 0 || event.movementY !== 0 ||
      (last !== null && (last.x !== x || last.y !== y))
    last = { x, y }
    if (changed) moved(event)
  }, options)
}

type MsgOf<B> = B extends Handles<infer Msg> ? Msg : never

/**
 * Sends `press` for a mouse or pen press, on `mousedown`, and `click` for a
 * `click` no such press came before: one from the keyboard or a touch, or one
 * a `label` forwards.
 */
export const pressable = <B extends Handles<any>>(
  builder: B,
  press: (pointerType: string) => MsgOf<B>,
  click: (pointerType: string) => MsgOf<B> = press,
  options?: { readonly preventDefault?: boolean }
): B =>
  builder
    .on(
      "mousedown",
      ({ button, pointerType }: Html.PointerPayload) =>
        button === 0 && pointerType !== "touch" ? press(pointerType) : undefined,
      options
    )
    .on("click", ({ pointerType, pressedElsewhere }: Html.ClickPayload) =>
      pointerType === "" || pointerType === "touch" || pressedElsewhere ? click(pointerType) : undefined)

export const methodOf = (
  pointerType: string
): "mouse" | "touch" | "pen" | "keyboard" =>
  pointerType === "touch" || pointerType === "pen"
    ? pointerType
    : pointerType === ""
    ? "keyboard"
    : "mouse"

/**
 * Tracks input-method composition until `signal` aborts. Treats keyCode 229
 * and keydowns within 20 ms of compositionend as composing too, covering
 * browsers that clear isComposing before the final keydown.
 */
export const trackComposing = (
  document: Document,
  signal: AbortSignal
): (event: KeyboardEvent) => boolean => {
  let ended = Number.NEGATIVE_INFINITY
  document.addEventListener("compositionend", (event) => {
    ended = event.timeStamp
  }, { capture: true, signal })
  return (event) =>
    event.isComposing || event.keyCode === 229 ||
    event.timeStamp - ended < 20
}

export const onScrollbar = (
  target: EventTarget | null,
  event: MouseEvent
): boolean => {
  if (!isHTMLElement(target)) return false
  const document = target.ownerDocument
  const style = document.defaultView?.getComputedStyle(target)
  if (style === undefined) return false
  const page = target === document.documentElement || target === document.body
  const scrollsX = (page || /auto|scroll/.test(style.overflowX)) &&
    target.clientWidth > 0 &&
    target.scrollWidth > target.clientWidth
  const scrollsY = (page || /auto|scroll/.test(style.overflowY)) &&
    target.clientHeight > 0 &&
    target.scrollHeight > target.clientHeight
  const onY = scrollsY && (style.direction === "rtl"
    ? event.offsetX <= target.offsetWidth - target.clientWidth
    : event.offsetX > target.clientWidth)
  return onY || (scrollsX && event.offsetY > target.clientHeight)
}

// Allow 400 ms after pointerup for a delayed click; browsers send no event
// to confirm that no click will follow.
export const lateClick = 400

// Wait briefly after pointerup for the press's click. The signal aborts when
// the wait ends.
export const onPressClick = (
  document: Document,
  press: PointerEvent,
  clicked: (click: MouseEvent, end: () => void) => void,
  ended?: () => void
): AbortSignal => {
  const done = new AbortController()
  const options = { capture: true, signal: done.signal }
  const end = () => {
    done.abort()
    ended?.()
  }
  const own = (next: PointerEvent) => next.pointerId === press.pointerId
  document.addEventListener("click", (click) => clicked(click, end), options)
  document.addEventListener(
    "pointerdown",
    (next) => next !== press && end(),
    options
  )
  document.addEventListener(
    "pointercancel",
    (next) => own(next) && end(),
    options
  )
  document.addEventListener("pointerup", (next) => {
    if (own(next)) setTimeout(end, lateClick)
  }, options)
  return done.signal
}
