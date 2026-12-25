import { focusedOf, listenTrees, within } from "./dom.ts"
import { onScrollbar } from "./interaction.ts"
import { claimPress, popupTakes, stackOf, throughClick, topFor } from "./layers.ts"
import { inKept } from "./topLayer.ts"

export interface Outside {
  readonly open: () => boolean
  readonly anyButton?: (() => boolean) | undefined
  readonly inside: (target: Node) => boolean
  // A submenu, which leaves the press to the menu around it.
  readonly nested?: boolean | undefined
  readonly pressed: (pointerType: string) => void
  readonly focused?: (() => void) | undefined
  // Focus left the inside region, even without a focusin event.
  // Skipped when `focused` already reported the move.
  readonly left?: (() => void) | undefined
}

export const listenOutside = (
  node: Element,
  signal: AbortSignal,
  outside: Outside
): void => {
  const document = node.ownerDocument
  const stack = stackOf(document)
  const isInside = (target: Node | null) => target !== null && outside.inside(target)
  const isOutside = (press: Event) => outside.open() && press.target !== null && !isInside(press.target as Node)
  if (outside.nested !== true) {
    const popup = { node, takes: isOutside }
    stack.popups.push(popup)
    signal.addEventListener("abort", () => {
      stack.popups.splice(stack.popups.indexOf(popup), 1)
    })
  }
  // A press that a popup or layer inside this one takes. The focus it moves
  // doesn't close this one either.
  let yielded: PointerEvent | undefined
  const yields = (press: PointerEvent): boolean => {
    if (popupTakes(stack, node, press)) return true
    const top = topFor(stack, "outside-press", press)
    return top !== undefined && within(node, top.node)
  }
  let touchPress = false
  const onPointerDown = (event: PointerEvent) => {
    touchPress = false
    if (!isOutside(event)) return
    if (yields(event)) {
      yielded = event
      return throughClick(document, event, () => {
        if (yielded === event) yielded = undefined
      })
    }
    // Also a press that doesn't close this popup, such as one on a toast: the
    // focus it moves can, and mustn't close the dialog around it as well.
    claimPress(stack, event)
    const target = event.target as Node
    const touch = event.pointerType === "touch"
    if (
      (event.button !== 0 && outside.anyButton?.() !== true) ||
      !event.isPrimary || inKept(target) ||
      (!touch && onScrollbar(target, event))
    ) return
    if (touch) touchPress = true
    else outside.pressed(event.pointerType)
  }
  const onClick = (event: MouseEvent) => {
    if (!touchPress) return
    touchPress = false
    if (isOutside(event)) outside.pressed("touch")
  }
  let settle: ReturnType<typeof setTimeout> | undefined
  const focused = outside.focused
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target as Node | null
    if (
      yielded === undefined && outside.open() && target !== null &&
      !outside.inside(target)
    ) {
      clearTimeout(settle)
      focused?.()
    }
  }
  const captured = { capture: true, signal }
  listenTrees(node, "pointerdown", onPointerDown, captured)
  listenTrees(node, "click", onClick, captured)
  if (focused !== undefined) listenTrees(node, "focusin", onFocusIn, captured)
  const left = outside.left
  if (left === undefined) return
  const onFocusOut = (event: FocusEvent) => {
    if (
      yielded !== undefined || !outside.open() ||
      !isInside(event.target as Node | null)
    ) return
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
