/**
 * How the test tools deliver a document or window event: `HtmlScene`'s
 * `fireDocument`, `fireCustomEvent` and `fireWindow`, and
 * `TestGlobalEvents`' `fire` and `fireCustomEvent`.
 *
 * @internal
 */
import * as scene from "../../internal/scene.ts"
import * as defaults from "./defaults.ts"

/** @internal */
export type Listener = (payload: unknown, preventDefault: () => void) => void

const key = defaults.keyPayload("", undefined)
const scroll = { top: 0, left: 0 }
const resize = { width: 0, height: 0 }
const pointerEvents: ReadonlySet<string> = new Set([
  "click",
  "pointerup",
  "pointercancel"
])

/**
 * Fires `event` on `target` at the capture listeners, then at the bubble ones,
 * and returns whether one cancelled the default. Native window events are not
 * cancelable, so `preventDefault` is a no-op there.
 *
 * `listening` is asked for a phase's listeners as the phase starts, as a
 * browser reads them, so a bubble listener the capture phase added hears the
 * event. Each gets `given` over the event's defaults and a `timeStamp` of `0`,
 * with `defaultPrevented` true when given so or once an earlier listener
 * cancelled.
 *
 * @internal
 */
export const fire = (
  target: "document" | "window",
  event: string,
  given: object | undefined,
  listening: (capture: boolean) => Iterable<Listener>
): boolean => {
  const defaults = target === "window"
    ? event === "scroll"
      ? scroll
      : event === "resize"
      ? resize
      : undefined
    : event === "keydown" || event === "keyup"
    ? key
    : event === "mousedown" || event === "mouseup"
    ? scene.mouse
    : pointerEvents.has(event)
    ? scene.pointer
    : undefined
  const prevented = (given as { readonly defaultPrevented?: unknown } | undefined)
    ?.defaultPrevented === true
  let cancelled = false
  const preventDefault = () => {
    if (target !== "window") cancelled = true
  }
  for (const capture of [true, false]) {
    for (const listener of listening(capture)) {
      listener({
        modal: false,
        ...defaults,
        timeStamp: 0,
        ...given,
        defaultPrevented: prevented || cancelled
      }, preventDefault)
    }
  }
  return cancelled
}

/**
 * Maps each `TestGlobalEvents` source to its phased dispatcher.
 * `atTarget` runs between capture and bubble listeners and returns whether
 * the target cancelled the default.
 *
 * @internal
 */
export const documents = new WeakMap<
  object,
  (event: string, payload: object, atTarget: () => boolean) => boolean
>()

export const custom = (
  given: { readonly detail?: unknown } | undefined
): object => ({
  ...given,
  detail: given?.detail ?? null
})
