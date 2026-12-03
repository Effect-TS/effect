// Pointer drags of rows between lists, shared by the Sortable module and the
// SortableList and SortableGroup components.
import * as Schema from "../../../Schema.ts"
import { isRtl } from "./direction.ts"
import { composedParent, elementOf, isElement, rootOf } from "./dom.ts"

export const listAttribute = "data-sortable-list"
export const itemAttribute = "data-sortable-item"
export const handleAttribute = "data-sortable-handle"
export const listSelector = "[" + listAttribute + "]"
export const itemSelector = "[" + itemAttribute + "]"
const handleSelector = "[" + handleAttribute + "]"

export const Place = Schema.Struct({ list: Schema.String, index: Schema.Number })

export type Place = typeof Place.Type

export const samePlace = (a: Place, b: Place): boolean => a.list === b.list && a.index === b.index

// What a mouse press on a row can't start a drag from.
export const noDrag =
  "button,a[href],input,select,textarea,label,summary,[contenteditable]:not([contenteditable='false']),[role=button],[role=slider],[role=checkbox],[role=switch],[role=menuitem],[role=option]"

// The px a press moves before it becomes a drag.
const slop = 4
// How near an edge, in px, the pointer scrolls toward it, and how fast at most.
const edge = 48
const maxScroll = 20

export const closestOf = (element: Element | null, selector: string): Element | null =>
  element?.closest(selector) ?? null

export const listAround = (element: Element): Element | null => closestOf(element.parentElement, listSelector)

// A list belongs to the node unless it sits in one of the node's rows, as
// a nested sortable list does.
export const owns = (node: Element, list: Element): boolean =>
  node.matches(listSelector)
    ? list === node
    : node.contains(list) && !node.contains(closestOf(list.parentElement, itemSelector))

const rowsOf = (list: Element): Array<Element> =>
  Array.from(list.querySelectorAll(itemSelector)).filter((row) => listAround(row) === list)

interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

const inside = (rect: Box, x: number, y: number): boolean =>
  x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom

// The topmost element at the point, other than the dragged row, so clipping
// and anything covering a list count.
const hitAt = (node: Element, row: Element, x: number, y: number): Element | undefined =>
  rootOf(node).elementsFromPoint(x, y).find((hit) => !row.contains(hit))

// The node's list holding `hit`, past any list nested in a row.
const listAt = (node: Element, hit: Element | undefined): Element | undefined => {
  for (let at = closestOf(hit ?? null, listSelector); at !== null; at = listAround(at)) {
    if (owns(node, at)) return at
  }
  return undefined
}

// Cross shadow roots so scrolling includes the host and its ancestors.
const above = (node: Element): Element | null => {
  for (let at = composedParent(node); at !== null; at = composedParent(at)) {
    if (isElement(at)) return at
  }
  return null
}

// The scroll offsets of every element above `node`, summed, so the
// dragged row can make up for content that scrolled under it.
const scrolled = (node: Element): { x: number; y: number } => {
  let x = 0
  let y = 0
  for (let at = above(node); at !== null; at = above(at)) {
    x += at.scrollLeft
    y += at.scrollTop
  }
  return { x, y }
}

const scrolls = (overflow: string | undefined): boolean => overflow === "auto" || overflow === "scroll"

const overflows = (element: Element): boolean => {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element)
  return (scrolls(style?.overflowY) && element.scrollHeight > element.clientHeight) ||
    (scrolls(style?.overflowX) && element.scrollWidth > element.clientWidth)
}

// Scroll faster near an edge; cap each zone at half the span to avoid overlap.
const toward = (start: number, end: number, at: number): number => {
  const zone = Math.min(edge, (end - start) / 2)
  return at - start < zone
    ? -Math.ceil(maxScroll * (1 - (at - start) / zone))
    : end - at < zone
    ? Math.ceil(maxScroll * (1 - (end - at) / zone))
    : 0
}

// Scrolls the innermost scroller around `from` that holds the pointer near
// one of its edges, the viewport last. Returns whether anything scrolled.
const scrollNear = (from: Element, x: number, y: number): boolean => {
  const document = from.ownerDocument
  const view = document.defaultView
  if (view === null) return false
  const page = document.scrollingElement
  for (let at: Element | null = from; at !== null; at = above(at)) {
    const viewport = at === page
    if (!viewport && !overflows(at)) continue
    const rect: Box = viewport
      ? { left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight }
      : at.getBoundingClientRect()
    if (!inside(rect, x, y)) continue
    const dx = toward(rect.left, rect.right, x)
    const dy = toward(rect.top, rect.bottom, y)
    if (dx === 0 && dy === 0) continue
    const { scrollLeft, scrollTop } = at
    at.scrollBy?.(dx, dy)
    if (at.scrollLeft !== scrollLeft || at.scrollTop !== scrollTop) return true
  }
  return false
}

export const dragX = "--sortable-drag-x"
export const dragY = "--sortable-drag-y"

// Where each dragging pointer is, so a preview drawn after it moved starts
// there.
export const pointers = new Map<number, { readonly x: number; readonly y: number }>()

export const offset = (node: HTMLElement, x: number, y: number) => {
  node.style.setProperty(dragX, x + "px")
  node.style.setProperty(dragY, y + "px")
}

// A press goes on to drag once it moves, and Escape can end that drag
// before the press is released.
interface Press {
  phase: "pressed" | "dragging" | "escaped"
  readonly end: (dropped: boolean) => void
  readonly abandon: () => void
}

const swallowClick = (view: Window | null) => {
  if (view === null) return
  const swallow = (click: Event) => {
    click.stopImmediatePropagation()
    click.preventDefault()
  }
  view.addEventListener("click", swallow, { capture: true, once: true })
  view.setTimeout(() => view.removeEventListener("click", swallow, { capture: true }))
}

// What a drag reports. `Started` also has where the pointer pressed and the
// row's box, for a preview. `Dropped` is a release over a list, even at
// `from`; any other end is `Cancelled`.
export type Drag =
  | {
    readonly _tag: "Started"
    readonly id: string
    readonly from: Place
    readonly pointer: number
    readonly x: number
    readonly y: number
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  }
  | { readonly _tag: "Over"; readonly id: string; readonly to: Place }
  | { readonly _tag: "Out"; readonly id: string }
  | {
    readonly _tag: "Dropped"
    readonly id: string
    readonly from: Place
    readonly to: Place
    // Where the row is at release, if still in the node's lists.
    readonly at: Place | undefined
  }
  | { readonly _tag: "Cancelled"; readonly id: string }

export interface DragOptions {
  readonly disabled: boolean
  readonly horizontal: boolean
}

export interface Drags {
  // Cancels a drag still running, still swallowing its release's click, and
  // drops a press that hasn't become a drag.
  readonly cancel: () => void
  readonly stop: () => void
}

// Follows presses on rows of `node`'s lists until `stop`. A finger or a pen
// drags from a handle, a mouse from anywhere in the row but its controls.
// The landing place comes from hit-testing the pointer, since a touch's
// events all go to the pressed element.
export const followDrags = (
  node: HTMLElement,
  options: () => DragOptions,
  report: (drag: Drag) => void
): Drags => {
  const document = node.ownerDocument
  const view = document.defaultView
  // The press being followed, which outlives a drag Escape ended.
  let press: Press | undefined

  const onDown = (down: PointerEvent) => {
    if (
      options().disabled || press !== undefined || down.button !== 0 ||
      !down.isPrimary
    ) return
    const target = elementOf(down.target)
    const row = closestOf(target, itemSelector)
    const list = row === null ? null : listAround(row)
    if (row === null || list === null || !owns(node, list)) return
    const onHandle = closestOf(closestOf(target, handleSelector), itemSelector) === row
    if (
      !onHandle &&
      (down.pointerType !== "mouse" || (closestOf(target, noDrag)?.contains(row) === false))
    ) return
    const id = row.getAttribute(itemAttribute)!
    const element = row as HTMLElement
    const listening = new AbortController()
    const signal = { signal: listening.signal }
    let x = down.clientX
    let y = down.clientY
    let base = { x: 0, y: 0 }
    let from: Place = { list: "", index: 0 }
    // Where the pressed row is now, unless it left the node's lists or the
    // element now shows another row.
    const placeNow = (): Place | undefined => {
      const at = listAround(row)
      return row.isConnected && at !== null && owns(node, at) && row.getAttribute(itemAttribute) === id
        ? { list: at.getAttribute(listAttribute)!, index: rowsOf(at).indexOf(row) }
        : undefined
    }
    let landing: Place | undefined
    let under: Element | undefined
    // The pointer's latest position, which the preview reads.
    const point = { x, y }
    let frame = 0

    const land = () => {
      under = hitAt(node, row, x, y)
      const at = listAt(node, under)
      if (at === undefined) {
        if (landing !== undefined) report({ _tag: "Out", id })
        landing = undefined
        return
      }
      const horizontal = options().horizontal
      const rtl = horizontal && isRtl(at)
      let index = 0
      for (const other of rowsOf(at)) {
        if (other === row) continue
        const rect = other.getBoundingClientRect()
        const middle = horizontal ? rect.left + rect.width / 2 : rect.top + rect.height / 2
        if (horizontal ? (rtl ? x > middle : x < middle) : y < middle) break
        index++
      }
      const to = { list: at.getAttribute(listAttribute)!, index }
      if (landing !== undefined && samePlace(landing, to)) return
      landing = to
      report({ _tag: "Over", id, to })
    }
    // Read layout before writing the row's offset.
    const follow = () => {
      land()
      const now = scrolled(element)
      point.x = x
      point.y = y
      offset(element, x - down.clientX + now.x - base.x, y - down.clientY + now.y - base.y)
    }
    const scroll = () => {
      frame = 0
      if (!scrollNear(under ?? row, x, y)) return
      follow()
      frame = view?.requestAnimationFrame(scroll) ?? 0
    }
    const start = (): boolean => {
      const at = placeNow()
      if (at === undefined) return false
      self.phase = "dragging"
      base = scrolled(element)
      from = at
      pointers.set(down.pointerId, point)
      // The row starts over its own place.
      landing = from
      const rect = element.getBoundingClientRect()
      report({
        _tag: "Started",
        id,
        from,
        pointer: down.pointerId,
        x: down.clientX,
        y: down.clientY,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      })
      // The release then reaches the row even outside the document.
      // Capturing only now leaves a press that doesn't move its click.
      try {
        element.setPointerCapture?.(down.pointerId)
      } catch {
        // The pointer is already gone, as after a synthetic event.
      }
      // A touch's capture moving off the pressed handle bubbles here too.
      element.addEventListener("lostpointercapture", (lost) => {
        if (lost.target === element && lost.pointerId === down.pointerId) abandon()
      }, signal)
      // A mouse press on text would select it as the row moves.
      const unselect = () => view?.getSelection()?.removeAllRanges()
      unselect()
      document.addEventListener("selectionchange", unselect, signal)
      document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || self.phase !== "dragging") return
        event.preventDefault()
        event.stopPropagation()
        abandon()
      }, { ...signal, capture: true })
      return true
    }
    const settle = () => {
      if (frame !== 0) view?.cancelAnimationFrame(frame)
      frame = 0
      pointers.delete(down.pointerId)
      element.style.removeProperty(dragX)
      element.style.removeProperty(dragY)
    }
    // Keep listening after cancellation to suppress the release's click.
    const abandon = () => {
      if (self.phase !== "dragging") return
      self.phase = "escaped"
      settle()
      report({ _tag: "Cancelled", id })
    }
    const end = (dropped: boolean) => {
      listening.abort()
      if (element.hasPointerCapture?.(down.pointerId) === true) {
        element.releasePointerCapture(down.pointerId)
      }
      settle()
      press = undefined
      if (self.phase !== "dragging") return
      report(
        dropped && landing !== undefined
          ? { _tag: "Dropped", id, from, to: landing, at: placeNow() }
          : { _tag: "Cancelled", id }
      )
    }
    const self: Press = { phase: "pressed", end, abandon }

    document.addEventListener("pointermove", (moved) => {
      if (moved.pointerId !== down.pointerId) return
      // A missed release leaves the last landing position unreliable.
      if (moved.buttons === 0) return end(false)
      if (self.phase === "escaped") return
      x = moved.clientX
      y = moved.clientY
      if (self.phase === "pressed") {
        if (Math.max(Math.abs(x - down.clientX), Math.abs(y - down.clientY)) < slop) return
        if (!start()) return end(false)
      }
      follow()
      if (frame === 0) frame = view?.requestAnimationFrame(scroll) ?? 0
    }, signal)
    // A new press from the same pointer means the document missed the
    // release. It runs before `onDown`, which can then take the press.
    document.addEventListener("pointerdown", (again) => {
      if (again.pointerId === down.pointerId) end(false)
    }, { ...signal, capture: true })
    // An image or a link in the row would start a native drag.
    document.addEventListener("dragstart", (event) => event.preventDefault(), signal)
    document.addEventListener("pointerup", (up) => {
      if (up.pointerId !== down.pointerId) return
      if (self.phase === "dragging") {
        x = up.clientX
        y = up.clientY
        follow()
      }
      // The release's click would pick the row up again.
      if (self.phase !== "pressed") swallowClick(view)
      end(true)
    }, signal)
    document.addEventListener("pointercancel", (cancelled) => {
      if (cancelled.pointerId === down.pointerId) end(false)
    }, signal)
    view?.addEventListener("blur", () => end(false), signal)
    press = self
  }

  node.addEventListener("pointerdown", onDown)
  return {
    cancel: () => press?.phase === "pressed" ? press.end(false) : press?.abandon(),
    stop: () => {
      node.removeEventListener("pointerdown", onDown)
      press?.end(false)
    }
  }
}
