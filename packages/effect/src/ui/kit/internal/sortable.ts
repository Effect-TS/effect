// The state machine, pointer tracking and parts shared by SortableList and
// SortableGroup. A SortableList is a group of one list.
import * as Effect from "../../../Effect.ts"
import * as Queue from "../../../Queue.ts"
import * as Schema from "../../../Schema.ts"
import * as Stream from "../../../Stream.ts"
import * as Command from "../../Command.ts"
import type * as Component from "../../Component.ts"
import * as Html from "../../html/Html.ts"
import * as HtmlCommand from "../../html/HtmlCommand.ts"
import * as HtmlSubscription from "../../html/HtmlSubscription.ts"
import * as Mount from "../../Mount.ts"
import * as Renderer from "../../Renderer.ts"
import * as Subscription from "../../Subscription.ts"
import * as UiSchema from "../../UiSchema.ts"
import * as View from "../../View.ts"
import * as ListNavigation from "../ListNavigation.ts"
import { flag, type Keyed, noSelect, ownStyle } from "./attributes.ts"
import { type Directed, isRtl, rightToLeft, watchDirectionWhile } from "./direction.ts"
import { composedParent, elementOf, isElement, rootOf } from "./dom.ts"

export const Place = Schema.Struct({ list: Schema.String, index: Schema.Number })

export type Place = typeof Place.Type

export interface List {
  readonly id: string
  readonly items: ReadonlyArray<string>
}

export interface Board {
  readonly lists: ReadonlyArray<List>
  readonly disabled: boolean
  readonly orientation: ListNavigation.Orientation
}

export interface Moved {
  readonly id: string
  readonly from: Place
  readonly to: Place
}

export interface Announcement {
  readonly _tag: "PickedUp" | "Moved" | "Dropped" | "Cancelled"
  readonly id: string
  readonly list: string
  readonly position: number
  readonly count: number
}

// The dragging pointer, where it pressed, and the row's box when the drag
// started.
const Start = {
  pointer: Schema.Number,
  x: Schema.Number,
  y: Schema.Number,
  left: Schema.Number,
  top: Schema.Number,
  width: Schema.Number,
  height: Schema.Number
}

export const Message = UiSchema.TaggedEnum({
  ClickedHandle: { id: Schema.String },
  PressedList: {},
  ReleasedPointer: {},
  PressedKey: { key: Schema.String },
  LeftList: {},
  ClickedList: { list: Schema.String },
  StartedDrag: { id: Schema.String, ...Start },
  DraggedOver: { list: Schema.String, index: Schema.Number },
  DraggedOut: {},
  Dropped: {},
  EndedDrag: {},
  ChangedProps: {},
  FoundDirection: { rtl: Schema.Boolean }
})

export type Message = typeof Message.Type

// `to` is an index in `list` once the row is out of its own list.
// `drag` is null for a move by handle. `pressed` keeps Safari's blur on
// mousedown from cancelling a move before the tapped element gets its click.
export const Model = Schema.Struct({
  moving: Schema.NullOr(Schema.Struct({
    id: Schema.String,
    list: Schema.String,
    to: Schema.Number,
    stepped: Schema.Boolean,
    drag: Schema.NullOr(Schema.Struct(Start)),
    over: Schema.Boolean
  })),
  ended: Schema.NullOr(Schema.Struct({
    dropped: Schema.Boolean,
    id: Schema.String,
    from: Place,
    to: Place,
    total: Schema.Number
  })),
  pressed: Schema.Boolean,
  rtl: Schema.Boolean
})

export type Model = typeof Model.Type

export const init = (): Model => ({ moving: null, ended: null, pressed: false, rtl: false })

const Handle = Html.ref("SortableHandle", "button")
const Item = Renderer.ref<globalThis.Element>("SortableItem")

// -- the board ---------------------------------------------------------------

const listOf = (board: Board, id: string): List | undefined => board.lists.find((list) => list.id === id)

const placeOf = (board: Board, id: string): Place | undefined => {
  for (const list of board.lists) {
    const index = list.items.indexOf(id)
    if (index >= 0) return { list: list.id, index }
  }
  return undefined
}

const totalOf = (board: Board): number => board.lists.reduce((total, list) => total + list.items.length, 0)

const samePlace = (a: Place, b: Place): boolean => a.list === b.list && a.index === b.index

// The last index a row from `from` can land at in `list`.
const lastIn = (list: List, from: Place): number => list.items.length - (list.id === from.list ? 1 : 0)

interface Move {
  readonly id: string
  readonly from: Place
  readonly to: Place
  readonly stepped: boolean
  readonly dragging: boolean
  readonly over: boolean
}

const moveOf = (board: Board, model: Model): Move | undefined => {
  const moving = model.moving
  if (moving === null || board.disabled) return undefined
  const from = placeOf(board, moving.id)
  const list = listOf(board, moving.list)
  if (from === undefined || list === undefined) return undefined
  return {
    id: moving.id,
    from,
    // Rows may have been removed since the landing place was chosen.
    to: { list: list.id, index: Math.min(moving.to, lastIn(list, from)) },
    stepped: moving.stepped,
    dragging: moving.drag !== null,
    over: moving.over
  }
}

// Accept either place: the consumer may decline the move.
const endedAt = (
  board: Board,
  ended: NonNullable<Model["ended"]>
): Place | undefined => {
  const at = placeOf(board, ended.id)
  return at !== undefined && ended.total === totalOf(board) &&
      (samePlace(at, ended.to) || samePlace(at, ended.from))
    ? at
    : undefined
}

const outdated = (board: Board, model: Model): boolean =>
  model.moving !== null
    ? moveOf(board, model) === undefined
    : model.ended !== null && endedAt(board, model.ended) === undefined

// -- update ------------------------------------------------------------------

interface Outcome {
  readonly model: Model
  readonly moved?: Moved | undefined
  readonly focus?: string | undefined
  readonly scroll?: string | undefined
}

const pickUp = (
  model: Model,
  id: string,
  at: Place,
  drag: NonNullable<Model["moving"]>["drag"]
): Outcome => ({
  model: {
    ...model,
    moving: { id, list: at.list, to: at.index, stepped: false, drag, over: drag === null },
    ended: null,
    pressed: false
  }
})

const commit = (
  board: Board,
  model: Model,
  move: Move,
  target: Place,
  focus: boolean
): Outcome => {
  const to = {
    list: target.list,
    index: Math.min(target.index, lastIn(listOf(board, target.list)!, move.from))
  }
  return {
    model: {
      ...model,
      moving: null,
      pressed: false,
      ended: { dropped: true, id: move.id, from: move.from, to, total: totalOf(board) }
    },
    moved: samePlace(to, move.from) ? undefined : { id: move.id, from: move.from, to },
    focus: focus ? move.id : undefined
  }
}

const cancel = (board: Board, model: Model): Outcome => {
  const moving = model.moving
  if (moving === null) return { model }
  const from = placeOf(board, moving.id)
  return {
    model: {
      ...model,
      moving: null,
      pressed: false,
      ended: moving.drag !== null || from === undefined
        ? null
        : { dropped: false, id: moving.id, from, to: from, total: totalOf(board) }
    }
  }
}

const crossOf = (orientation: ListNavigation.Orientation): ListNavigation.Orientation =>
  orientation === "vertical" ? "horizontal" : "vertical"

const step = (
  board: Board,
  rtl: boolean,
  model: Model,
  move: Move,
  key: string
): Outcome => {
  if (key === "Escape") return cancel(board, model)
  const { lists, orientation } = board
  const at = lists.findIndex((list) => list.id === move.to.list)
  const cross = ListNavigation.arrowKeys(crossOf(orientation), rtl)
  const hop = key === cross.next ? 1 : key === cross.previous ? -1 : 0
  const list = lists[at + hop]
  if (list === undefined) return { model }
  const index = hop !== 0
    ? Math.min(move.to.index, lastIn(list, move.from))
    : ListNavigation.target(key, {
      at: move.to.index,
      last: lastIn(list, move.from),
      orientation,
      rtl,
      loop: "none"
    })
  if (index === undefined || (hop === 0 && index === move.to.index)) {
    return { model }
  }
  const items = list.items
  return {
    model: {
      ...model,
      moving: { ...model.moving!, list: list.id, to: index, stepped: true }
    },
    scroll: items[Math.min(index, items.length - 1)]
  }
}

const reduce = (
  board: Board,
  rtl: boolean,
  model: Model,
  message: Message
): Outcome => {
  const move = moveOf(board, model)
  const keyboard = move !== undefined && !move.dragging
  const dragging = move !== undefined && move.dragging
  switch (message._tag) {
    case "ClickedHandle": {
      const at = placeOf(board, message.id)
      if (board.disabled || at === undefined) return { model }
      return !keyboard
        ? pickUp(model, message.id, at, null)
        : commit(board, model, move, message.id === move.id ? move.to : at, true)
    }
    case "PressedKey":
      return keyboard ? step(board, rtl, model, move, message.key) : { model }
    case "PressedList":
      return { model: { ...model, pressed: true } }
    case "ReleasedPointer":
      return { model: { ...model, pressed: false } }
    case "LeftList":
      return model.pressed ? { model } : cancel(board, model)
    case "ClickedList": {
      const list = listOf(board, message.list)
      return keyboard && list !== undefined
        ? commit(board, model, move, { list: list.id, index: lastIn(list, move.from) }, true)
        : { model }
    }
    case "StartedDrag": {
      const { _tag, id, ...start } = message
      const at = placeOf(board, id)
      return board.disabled || at === undefined ? { model } : pickUp(model, id, at, start)
    }
    case "DraggedOver": {
      const { index, list } = message
      const moving = model.moving!
      return !dragging || listOf(board, list) === undefined ||
          (moving.over && moving.list === list && moving.to === index)
        ? { model }
        : { model: { ...model, moving: { ...moving, list, to: index, over: true } } }
    }
    case "DraggedOut":
      return dragging && move.over
        ? { model: { ...model, moving: { ...model.moving!, over: false } } }
        : { model }
    case "Dropped":
      return !dragging
        ? { model }
        : move.over
        ? commit(board, model, move, move.to, false)
        : cancel(board, model)
    case "EndedDrag":
      return model.moving?.drag != null ? cancel(board, model) : { model }
    // Clear stale state so later props cannot revive a move or announcement.
    case "ChangedProps":
      return !outdated(board, model)
        ? { model }
        : model.moving === null
        ? { model: { ...model, ended: null } }
        : cancel(board, model)
    case "FoundDirection":
      return { model: { ...model, rtl: message.rtl } }
  }
}

const released = Message.ReleasedPointer()
const releasedPointer = [
  HtmlSubscription.onDocument("mouseup", released),
  HtmlSubscription.onDocument("pointercancel", released),
  HtmlSubscription.onWindow("blur", released)
]

const changedProps = Subscription.make(
  "changedProps",
  Stream.make(Message.ChangedProps())
)

// -- the pointer -------------------------------------------------------------

const listAttribute = "data-sortable-list"
const itemAttribute = "data-sortable-item"
const handleAttribute = "data-sortable-handle"
const listSelector = "[" + listAttribute + "]"
const itemSelector = "[" + itemAttribute + "]"
const handleSelector = "[" + handleAttribute + "]"

// What a mouse press on a row can't start a drag from.
const noDrag =
  "button,a[href],input,select,textarea,label,summary,[contenteditable]:not([contenteditable='false']),[role=button],[role=slider],[role=checkbox],[role=switch],[role=menuitem],[role=option]"

// The px a press moves before it becomes a drag.
const slop = 4
// How near an edge, in px, the pointer scrolls toward it, and how fast at most.
const edge = 48
const maxScroll = 20

const closestOf = (element: Element | null, selector: string): Element | null => element?.closest(selector) ?? null

// The list a row, or anything else, sits directly in.
const listAround = (element: Element): Element | null => closestOf(element.parentElement, listSelector)

// A list belongs to the node unless it sits in one of the node's rows, as
// a nested sortable list does.
const owns = (node: Element, list: Element): boolean =>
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

// The element above `node`, past the host of a shadow root, so a scroller
// outside the root counts.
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

// How far to scroll toward an edge the pointer at `at` is near, faster
// nearer. In a short scroller each edge gets half.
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

const dragX = "--sortable-drag-x"
const dragY = "--sortable-drag-y"

// Where each dragging pointer is, so a preview drawn after it moved starts
// there.
const pointers = new Map<number, { readonly x: number; readonly y: number }>()

const offset = (node: HTMLElement, x: number, y: number) => {
  node.style.setProperty(dragX, x + "px")
  node.style.setProperty(dragY, y + "px")
}

// Moves the preview with the drag's pointer, which pressed at `x` and `y`.
const FollowPointer = Mount.makeStream(
  "SortableFollowPointer",
  { args: { pointer: Schema.Number, x: Schema.Number, y: Schema.Number } },
  (element: unknown, { pointer, x, y }) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const node = element as HTMLElement
          const listening = new AbortController()
          const at = pointers.get(pointer) ?? { x, y }
          offset(node, at.x - x, at.y - y)
          node.ownerDocument.addEventListener("pointermove", (moved) => {
            if (moved.pointerId === pointer) offset(node, moved.clientX - x, moved.clientY - y)
          }, { signal: listening.signal })
          return listening
        }),
        (listening) => Effect.sync(() => listening.abort())
      )
    )
)

// A press goes on to drag once it moves, and Escape can end that drag
// before the press is released.
interface Press {
  phase: "pressed" | "dragging" | "escaped"
  readonly end: (dropped: boolean) => void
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

const TrackDragArgs = {
  disabled: Schema.Boolean,
  horizontal: Schema.Boolean,
  // A drag the model follows. When it stops, a drag still running ends.
  dragging: Schema.Boolean,
  // A move by handle, which a click in a list drops.
  picking: Schema.Boolean,
  // Watch the CSS `direction`, with no `DirectionProvider` to decide it.
  css: Schema.Boolean
}

// Presses on rows, the drag that follows, clicks in lists during a move by
// handle, and the CSS `direction`. A finger or a pen drags from a handle,
// which has `touch-action: none`, and a mouse from anywhere in the row but
// its controls. The landing place comes from the pointer's position against
// row midpoints, since a touch's events all go to the pressed element.
const TrackDrag = Mount.makeStream(
  "SortableTrackDrag",
  { args: TrackDragArgs },
  (element: unknown, args, changes) =>
    Stream.callback<Message>((queue) =>
      Effect.gen(function*() {
        const node = element as HTMLElement
        const document = node.ownerDocument
        const view = document.defaultView
        const send = (message: Message) => Queue.offerUnsafe(queue, message)
        let current = args
        // The press being followed, which outlives a drag Escape ended.
        let press: Press | undefined
        yield* watchDirectionWhile(node, args, changes, (rtl) => send(Message.FoundDirection({ rtl })))

        const onDown = (down: PointerEvent) => {
          if (
            current.disabled || press !== undefined || down.button !== 0 ||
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
          const options = { signal: listening.signal }
          let x = down.clientX
          let y = down.clientY
          let base = { x: 0, y: 0 }
          let landing: Place | undefined
          let under: Element | undefined
          let frame = 0

          const land = () => {
            under = hitAt(node, row, x, y)
            const at = listAt(node, under)
            if (at === undefined) {
              if (landing !== undefined) send(Message.DraggedOut())
              landing = undefined
              return
            }
            const horizontal = current.horizontal
            const rtl = horizontal && isRtl(at)
            let index = 0
            for (const other of rowsOf(at)) {
              if (other === row) continue
              const rect = other.getBoundingClientRect()
              const middle = horizontal ? rect.left + rect.width / 2 : rect.top + rect.height / 2
              if (horizontal ? (rtl ? x > middle : x < middle) : y < middle) break
              index++
            }
            const list = at.getAttribute(listAttribute)!
            if (landing !== undefined && samePlace(landing, { list, index })) return
            landing = { list, index }
            send(Message.DraggedOver({ list, index }))
          }
          // Reads the layout before moving the row, so a move lays out once.
          const follow = () => {
            land()
            const now = scrolled(element)
            pointers.set(down.pointerId, { x, y })
            offset(element, x - down.clientX + now.x - base.x, y - down.clientY + now.y - base.y)
          }
          const scroll = () => {
            frame = 0
            if (!scrollNear(under ?? row, x, y)) return
            follow()
            frame = view?.requestAnimationFrame(scroll) ?? 0
          }
          const start = () => {
            self.phase = "dragging"
            base = scrolled(element)
            const rect = element.getBoundingClientRect()
            send(Message.StartedDrag({
              id,
              pointer: down.pointerId,
              x: down.clientX,
              y: down.clientY,
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height
            }))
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
            }, options)
            // A mouse press on text would select it as the row moves.
            const unselect = () => view?.getSelection()?.removeAllRanges()
            unselect()
            document.addEventListener("selectionchange", unselect, options)
            document.addEventListener("keydown", (event) => {
              if (event.key !== "Escape" || self.phase !== "dragging") return
              event.preventDefault()
              event.stopPropagation()
              abandon()
            }, { ...options, capture: true })
          }
          const settle = () => {
            if (frame !== 0) view?.cancelAnimationFrame(frame)
            frame = 0
            pointers.delete(down.pointerId)
            element.style.removeProperty(dragX)
            element.style.removeProperty(dragY)
          }
          // Cancels the drag while the press is still down, listening on for
          // its release to swallow the click it makes.
          const abandon = () => {
            if (self.phase !== "dragging") return
            self.phase = "escaped"
            settle()
            send(Message.EndedDrag())
          }
          // Stops listening, and ends a drag still running: `dropped` drops it
          // where it landed, otherwise it cancels.
          const end = (dropped: boolean) => {
            listening.abort()
            if (element.hasPointerCapture?.(down.pointerId) === true) {
              element.releasePointerCapture(down.pointerId)
            }
            settle()
            press = undefined
            if (self.phase === "dragging") send(dropped ? Message.Dropped() : Message.EndedDrag())
          }
          const self: Press = { phase: "pressed", end }

          document.addEventListener("pointermove", (moved) => {
            if (moved.pointerId !== down.pointerId) return
            // A move with no button down means the document missed the
            // release, so where the drag last landed may not be where it ended.
            if (moved.buttons === 0) return end(false)
            if (self.phase === "escaped") return
            x = moved.clientX
            y = moved.clientY
            if (self.phase === "pressed") {
              if (Math.max(Math.abs(x - down.clientX), Math.abs(y - down.clientY)) < slop) return
              start()
            }
            follow()
            if (frame === 0) frame = view?.requestAnimationFrame(scroll) ?? 0
          }, options)
          // A new press from the same pointer means the document missed the
          // release. It runs before `onDown`, which can then take the press.
          document.addEventListener("pointerdown", (again) => {
            if (again.pointerId === down.pointerId) end(false)
          }, { ...options, capture: true })
          // An image or a link in the row would start a native drag.
          document.addEventListener("dragstart", (event) => event.preventDefault(), options)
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
          }, options)
          document.addEventListener("pointercancel", (cancelled) => {
            if (cancelled.pointerId === down.pointerId) end(false)
          }, options)
          view?.addEventListener("blur", () => end(false), options)
          press = self
        }

        // A click in a list but not on a row drops a row moved by handle at
        // the end of that list.
        const onClick = (click: MouseEvent) => {
          if (!current.picking) return
          const target = elementOf(click.target)
          const list = closestOf(target, listSelector)
          const row = closestOf(target, itemSelector)
          if (
            list === null || !owns(node, list) || (row !== null && listAround(row) === list) ||
            closestOf(target, noDrag)?.contains(list) === false
          ) return
          send(Message.ClickedList({ list: list.getAttribute(listAttribute)! }))
        }

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            node.addEventListener("pointerdown", onDown)
            node.addEventListener("click", onClick)
          }),
          () =>
            Effect.sync(() => {
              node.removeEventListener("pointerdown", onDown)
              node.removeEventListener("click", onClick)
              press?.end(false)
            })
        )
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            const ended = current.dragging && !next.dragging
            current = next
            // A drag Escape ended still swallows its release's click.
            if ((next.disabled || ended) && press?.phase !== "escaped") press?.end(false)
          })).pipe(Effect.forkScoped)
      })
    )
)

// -- parts -------------------------------------------------------------------

type Update<P, E> = Component.Update<Model, Message, E, P> & Directed

// The row a move would land next to, and the list it would land in.
interface Mark {
  readonly list: string
  readonly row?: string | undefined
  readonly position?: "before" | "after" | undefined
}

const markOf = (board: Board, move: Move | undefined): Mark | undefined => {
  if (move === undefined || !move.over || samePlace(move.from, move.to)) {
    return undefined
  }
  const { from, to } = move
  const items = listOf(board, to.list)!.items
  return to.list === from.list
    ? { list: to.list, row: items[to.index], position: to.index > from.index ? "after" : "before" }
    : to.index < items.length
    ? { list: to.list, row: items[to.index], position: "before" }
    : { list: to.list, row: items.at(-1), position: "after" }
}

const announcementOf = (
  board: Board,
  model: Model,
  move: Move | undefined
): Announcement | undefined => {
  if (move !== undefined) {
    const { from, id, to } = move
    return move.dragging ? undefined : {
      _tag: move.stepped ? "Moved" : "PickedUp",
      id,
      list: to.list,
      position: to.index + 1,
      count: listOf(board, to.list)!.items.length + (to.list === from.list ? 0 : 1)
    }
  }
  const ended = model.ended
  const at = ended === null ? undefined : endedAt(board, ended)
  return at === undefined ? undefined : {
    _tag: ended!.dropped ? "Dropped" : "Cancelled",
    id: ended!.id,
    list: at.list,
    position: at.index + 1,
    count: listOf(board, at.list)!.items.length
  }
}

const previewBox = (drag: NonNullable<NonNullable<Model["moving"]>["drag"]>): string =>
  "position:fixed;inset:auto;margin:0;box-sizing:border-box;pointer-events:none;" +
  "left:" + drag.left + "px;top:" + drag.top + "px;width:" + drag.width + "px;height:" + drag.height +
  "px;translate:var(" + dragX + ",0px) var(" + dragY + ",0px)"

// Adds `id` to `seen`, failing if it's there already.
const add = (name: string, what: string, seen: Set<string>, id: string): void => {
  if (seen.has(id)) throw new Error(name + ": two " + what + " have the id " + JSON.stringify(id))
  seen.add(id)
}

const pressedList = Message.PressedList()
const leftList = Message.LeftList()
const handleStyle = ownStyle("touch-action:none;" + noSelect)

export const make = <P, E>(
  name: string,
  boardOf: (props: P) => Board,
  event: (moved: Moved) => E
) => {
  const update = ($: Update<P, E>, message: Message) => {
    const { focus, model, moved, scroll } = reduce(
      boardOf($.props),
      rightToLeft($.reads.provider, $.model.rtl),
      $.model,
      message
    )
    if (moved === undefined && focus === undefined && scroll === undefined) return model
    const next = moved === undefined ? $.set(model) : $.set(model).emit(event(moved))
    if (focus !== undefined) {
      return next.run(HtmlCommand.Focus.make({ ref: Handle.at(focus) }).pipe(Command.asNoop))
    }
    return scroll === undefined ? next : next.run(
      HtmlCommand.ScrollIntoView.make({
        ref: Item.at(scroll),
        options: { block: "nearest", inline: "nearest" }
      }).pipe(Command.asNoop)
    )
  }

  const subscriptions = ({ model, props }: { readonly model: Model; readonly props: P }) => [
    ...(model.pressed ? releasedPointer : []),
    outdated(boardOf(props), model) && changedProps
  ]

  const parts = (
    p: Component.PartsHelper<Message, P, Html.Elements> & Directed,
    model: Model
  ) => {
    const board = boardOf(p.props)
    const { disabled, lists, orientation } = board
    const horizontal = orientation === "horizontal"
    const ids = new Set<string>()
    const listIds = new Set<string>()
    for (const list of lists) {
      add(name, "lists", listIds, list.id)
      for (const id of list.items) add(name, "items", ids, id)
    }
    const known = (id: string): void => {
      if (!ids.has(id)) {
        throw new Error(name + ": no item with id " + JSON.stringify(id) + " in items")
      }
    }

    const move = moveOf(board, model)
    const keyboard = move !== undefined && !move.dragging
    const dragging = move !== undefined && move.dragging
    const mark = markOf(board, move)
    const cross = crossOf(orientation)
    const state = {
      "data-orientation": orientation,
      "data-moving": flag(move !== undefined),
      "data-dragging": flag(dragging),
      "data-disabled": flag(disabled)
    }

    const root = (b: View.ContainerBuilder<Message>) => {
      const own = !keyboard ? b : b.on(
        "focusout",
        (payload) => (payload as Html.FocusOutPayload).within ? undefined : leftList
      )
      return own.onMount(TrackDrag({
        disabled,
        horizontal,
        dragging,
        picking: keyboard,
        css: p.reads.provider === undefined && (horizontal || lists.length > 1)
      }))
    }

    const rootPart = p.part((b) => root(b.attrs(state)))

    const listPart = p.part((b, id: string, own: boolean) => {
      if (!listIds.has(id)) {
        throw new Error(name + ": no list with id " + JSON.stringify(id) + " in lists")
      }
      const attrs = b.attrs({
        ...state,
        [listAttribute]: id,
        "data-drop-target": flag(mark?.list === id)
      })
      const pressing = keyboard ? attrs.on("mousedown", pressedList) : attrs
      return own ? root(pressing) : pressing
    })

    const itemPart = p.part((b, id: string) => {
      known(id)
      return b.attrs({
        [itemAttribute]: id,
        "data-moving": flag(move?.id === id),
        "data-dragging": flag(dragging && move.id === id),
        "data-drop-position": mark?.row === id ? mark.position : undefined
      }).ref(Item.at(id) as never)
    })

    const handlePart = p.part("button", (b, id: string) => {
      known(id)
      const own = b
        .attrs({
          type: "button",
          "aria-disabled": undefined,
          "aria-pressed": `${keyboard && move.id === id}`,
          [handleAttribute]: "",
          "data-moving": flag(move?.id === id),
          "data-disabled": flag(disabled)
        })
        .disabled(disabled)
        .ref(Handle.at(id))
        .on("click", Message.ClickedHandle({ id }))
        .forward(handleStyle)
      return !keyboard ? own : own.on(
        "keydown",
        (key) =>
          !key.composing && (
              key.key === "Escape" || ListNavigation.isKey(key, orientation) ||
              (lists.length > 1 && key.key !== "Home" && key.key !== "End" && ListNavigation.isKey(key, cross))
            )
            ? Message.PressedKey({ key: key.key })
            : undefined,
        { preventDefault: true }
      )
    })

    const drag = model.moving?.drag ?? null
    const previewPart = p.part((b) =>
      b.attrs({ popover: "manual", "aria-hidden": "true" })
        .prop("popoverOpen", true)
        .forward(ownStyle(previewBox(drag!)))
        .onMount(FollowPointer({ pointer: drag!.pointer, x: drag!.x, y: drag!.y }))
    )

    const moving: Moved | undefined = move === undefined ? undefined : { id: move.id, from: move.from, to: move.to }
    return {
      moving,
      dragging,
      announcement: announcementOf(board, model, move),
      disabled,
      orientation,
      root: rootPart,
      list: listPart,
      item: View.wrapPart(
        itemPart,
        <B extends Keyed<string>>(
          { element, id }: { readonly element: B; readonly id: string }
        ): ReturnType<B["attr"]> => itemPart(element.key(id), id)
      ),
      handle: View.wrapPart(
        handlePart,
        <B extends View.PartTarget<"button">>(
          { element, id }: { readonly element: B; readonly id: string }
        ): ReturnType<B["attr"]> => handlePart(element, id)
      ),
      preview: View.wrapPart(
        previewPart,
        <B extends View.PartTarget<string>>(element: B): ReturnType<B["attr"]> | undefined =>
          dragging ? previewPart(element) : undefined
      ),
      status: p.part((b) =>
        b.attrs({
          role: "status",
          "aria-live": "polite",
          "aria-atomic": "true"
        })
      )
    }
  }

  return { update, subscriptions, parts }
}
