import { elementOf, focusedOf, listenTrees } from "./dom.ts"
import { onScrollbar } from "./interaction.ts"
import { claimPress, joinLight, stackOf } from "./layers.ts"
import { inKept } from "./topLayer.ts"

export interface Outside {
  readonly open: () => boolean
  readonly anyButton?: (() => boolean) | undefined
  readonly inside: (target: Node) => boolean
  readonly pressed: (pointerType: string) => void
  readonly focused?: ((target: Node) => void) | undefined
  // Focus left the inside region, even without a focusin event.
  // Skipped when `focused` already reported the move.
  readonly left?: (() => void) | undefined
}

// Interactive content, whose clicks a label around it leaves alone, or a label.
const interactive =
  "a[href],audio[controls],button,details,embed,iframe,img[usemap],input,select,textarea,video[controls],label"

// The label that would forward a click on `target` to its control.
const labelAt = (target: EventTarget | null): HTMLLabelElement | undefined => {
  const element = elementOf(target)?.closest(interactive)
  return element?.localName === "label" ? element as HTMLLabelElement : undefined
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
  // A label around the popup and its trigger would forward a click in the popup to the trigger.
  const around = node.closest("label")
  const keepClick = (event: MouseEvent) => {
    if (around !== null && labelAt(event.target) === around) event.preventDefault()
  }
  // A press on the label of a control inside counts as one on the control, which gets the click.
  const onLabel = (target: Node) => !node.contains(target) && isInside(labelAt(target)?.control ?? null)
  // The press that opens the popup can precede this listener.
  let ownPress = true
  let touchPress = false
  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as Node
    // The blocker is in the node, though a press on it is outside.
    const inNode = node.contains(target)
    touchPress = false
    ownPress = inNode || isInside(target)
    if (!isOutside(event)) return
    // Also a press that doesn't close the popup, such as one on a toast: the
    // focus it moves can, and mustn't close the dialog as well.
    const pressing = claimPress(stack, event)
    // The popup can unmount before the click, and the document sees a click in
    // a shadow root on its host, so listen on the label.
    if (inNode) around?.addEventListener("click", keepClick, { signal: pressing })
    if (
      (event.button !== 0 && outside.anyButton?.() !== true) ||
      !event.isPrimary || inKept(target) || onLabel(target)
    ) return
    if (event.pointerType === "touch") touchPress = true
    else if (!onScrollbar(target, event)) outside.pressed(event.pointerType)
  }
  const onClick = (event: MouseEvent) => {
    if (ownPress) keepClick(event)
    if (!touchPress) return
    touchPress = false
    if (isOutside(event)) outside.pressed("touch")
  }
  // Keeps focus where it is until the label's click.
  const onMouseDown = (event: MouseEvent) => {
    if (isOutside(event) && onLabel(event.target as Node)) event.preventDefault()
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
  listenTrees(node, "mousedown", onMouseDown, captured)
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
