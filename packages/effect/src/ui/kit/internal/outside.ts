import { elementOf, focusedOf, listenTrees } from "./dom.ts"
import { onScrollbar } from "./interaction.ts"
import { claimPress, joinLight, stackOf } from "./layers.ts"
import { inKept } from "./topLayer.ts"

export interface Outside {
  readonly open: () => boolean
  readonly anyButton?: (() => boolean) | undefined
  readonly inside: (target: Node) => boolean
  // A press on its label isn't outside: the click the label forwards closes the popup.
  readonly trigger?: (() => HTMLElement | null) | undefined
  readonly pressed: (pointerType: string) => void
  readonly focused?: ((target: Node) => void) | undefined
  // Focus left the inside region, even without a focusin event.
  // Skipped when `focused` already reported the move.
  readonly left?: (() => void) | undefined
}

export const listenOutside = (
  node: HTMLElement,
  signal: AbortSignal,
  outside: Outside
): void => {
  const stack = stackOf(node.ownerDocument)
  const isInside = (target: Node | null) => target !== null && outside.inside(target)
  const isOutside = (event: Event) => outside.open() && event.target !== null && !isInside(event.target as Node)
  // Keeps the press from the dialog around the popup. The popup itself closes
  // whether or not it is the top layer.
  joinLight(stack, {
    node,
    open: outside.open,
    takes: (claim, event) => claim === "outside-press" && event?.type === "pointerdown" && isOutside(event),
    cancelled: () => {},
    light: true
  }, signal)
  const onLabel = (target: Node) =>
    Array.from((outside.trigger?.() as HTMLButtonElement | null | undefined)?.labels ?? [])
      .some((label) => label.contains(target))
  // The press that opens the popup can precede this listener.
  let ownPress = true
  let touchPress = false
  const onPointerDown = (event: PointerEvent) => {
    touchPress = false
    ownPress = isInside(event.target as Node | null)
    if (!isOutside(event)) return
    // Also a press that doesn't close the popup, such as one on a toast: the
    // focus it moves can, and mustn't close the dialog as well.
    claimPress(stack, event)
    const target = event.target as Node
    if (
      (event.button !== 0 && outside.anyButton?.() !== true) ||
      !event.isPrimary || inKept(target) || onLabel(target)
    ) return
    if (event.pointerType === "touch") touchPress = true
    else if (!onScrollbar(target, event)) outside.pressed(event.pointerType)
  }
  const onClick = (event: MouseEvent) => {
    if (ownPress) {
      // A label around the popup and its trigger would forward the click to the trigger.
      const label = elementOf(event.target)?.closest("a,button,input,select,summary,textarea,label")
      if (label?.localName === "label" && label.contains(node)) event.preventDefault()
    }
    if (!touchPress) return
    touchPress = false
    if (isOutside(event)) outside.pressed("touch")
  }
  let settle: ReturnType<typeof setTimeout> | undefined
  const focused = outside.focused
  const onFocusIn = (event: FocusEvent) => {
    if (isOutside(event)) {
      clearTimeout(settle)
      focused?.(event.target as Node)
    }
  }
  const captured = { capture: true, signal }
  listenTrees(node, "pointerdown", onPointerDown, captured)
  listenTrees(node, "click", onClick, captured)
  if (focused !== undefined) listenTrees(node, "focusin", onFocusIn, captured)
  const left = outside.left
  if (left === undefined) return
  const onFocusOut = (event: FocusEvent) => {
    if (!outside.open() || !isInside(event.target as Node | null)) return
    clearTimeout(settle)
    settle = setTimeout(() => {
      if (outside.open() && !isInside(focusedOf(node))) left()
    }, 0)
  }
  listenTrees(node, "focusout", onFocusOut, captured)
  signal.addEventListener("abort", () => clearTimeout(settle))
}

export const releasedOutside = (
  event: MouseEvent,
  inside: (target: Node) => boolean,
  anchor: Element | null
): boolean => {
  const target = event.target as Node | null
  if (target === null || inside(target)) return false
  if (anchor === null) return true
  const r = anchor.getBoundingClientRect()
  return event.clientX < r.left || event.clientX > r.right ||
    event.clientY < r.top || event.clientY > r.bottom
}
