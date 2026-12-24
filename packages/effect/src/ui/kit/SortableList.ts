/**
 * A headless list reordered by dragging rows or activating handles.
 * The consumer owns the order: `SortableList` emits `Reordered { from, to }`
 * and renders the order supplied in `items`.
 *
 * **Details**
 *
 * The component tracks the move and provides announcement data. A drop by
 * handle focuses the moved row's handle. A pointer drop leaves focus unchanged.
 * To move rows between lists, use `SortableGroup`.
 *
 * Anatomy:
 *
 * | Part     | Element                                      |
 * | :------- | :------------------------------------------- |
 * | `list`   | any element, usually a `<ul>` or `<ol>`       |
 * | `item`   | any element, one per entry in `items`        |
 * | `handle` | `<button>`, one in each item                 |
 * | `preview` | any element, drawn during a pointer drag    |
 * | `status` | any element, a polite live region            |
 *
 * `list`, `preview` and `status` take the consumer's builder. `item` and `handle`
 * take `{ element, id }`, with the `id` of one entry in `items`; an `id`
 * that isn't there fails the render. `item` keys its element with `id`, so
 * rows keep their DOM nodes when the order changes. No part adds markup.
 *
 * Data attributes:
 *
 * Present with an empty value or absent, except `data-orientation` and
 * `data-drop-position`:
 *
 * - `list`: `data-orientation`, `data-moving`, `data-dragging` during a
 *   pointer drag, `data-drop-target` while a move would change the order,
 *   and `data-disabled`
 * - `item`: `data-moving` and `data-dragging` on the row being moved, and
 *   `data-drop-position`, `"before"` or `"after"`, on the row the moved one
 *   would land next to
 * - `handle`: `data-moving` and `data-disabled`
 *
 * Dragging:
 *
 * Drag a handle with touch, pen or mouse, or drag a row with the mouse
 * outside its controls. A drag starts after 4px of movement. Handles set
 * `touch-action: none`; touch scrolling remains available outside them.
 * A press without movement stays a click. The click after a drag is suppressed.
 *
 * The pointer position and row midpoints determine the insertion position,
 * including over list padding and gaps. A horizontal list can wrap onto several
 * lines, and the line nearest the pointer is used. Releasing outside the visible,
 * uncovered list cancels the drag. Escape, pointer cancellation, loss of
 * pointer capture and window blur also cancel it. The row captures the
 * pointer to receive releases outside the document. Dragging near an edge
 * of a scrolling ancestor or the viewport scrolls it along the orientation,
 * and across it only when a horizontal list wraps.
 *
 * The dragged row gets `--sortable-drag-x` and `--sortable-drag-y`, how far
 * it has moved, so `translate: var(--sortable-drag-x) var(--sortable-drag-y)`
 * makes it follow the pointer. Where an ancestor would clip it, draw
 * `preview` instead: a manual popover with `position: fixed` at the row's
 * starting box, moved with the pointer by the same variables. A browser
 * gives a popover a border, padding and a background, so reset those on it.
 *
 * Keyboard:
 *
 * The handle is a native `<button type="button">`, so Enter, Space, a tap and
 * a screen reader's activation all arrive as its `click`:
 *
 * | Input                        | Action                                    |
 * | :--------------------------- | :---------------------------------------- |
 * | Activate a handle            | pick its row up                           |
 * | Down, Up (Right, Left)       | move the landing place by one, no wrap    |
 * | Home, End                    | move the landing place to either end      |
 * | Activate the moved handle    | drop at the landing place                 |
 * | Activate another handle      | drop at that row's place                  |
 * | Escape, or focus leaving     | cancel                                    |
 *
 * A horizontal list moves with Right and Left, swapped in a right-to-left
 * layout. The keys are cancelled only during a move, so an enclosing dialog
 * keeps Escape otherwise. A touch screen reader user double-taps one handle,
 * swipes to another row, and double-taps its handle.
 *
 * Announcements:
 *
 * The parts carry `announcement`: what happened last, the row's `id`, its
 * 1-based `position` and the `count` of rows. Write the sentence in the
 * `status` part, in the user's language, and include how to move the row in
 * the `PickedUp` one. `Dropped` reports the row's current position in `items`,
 * even if the consumer declines the reorder. The announcement clears when
 * the row leaves `items`, the row count changes, or its position matches
 * neither the source nor the destination.
 *
 * **Example** (A reorderable todo list)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "effect/ui"
 * import { Html, HtmlServer } from "effect/ui/html"
 * import { SortableList } from "effect/ui/kit"
 * import { Effect, Schema } from "effect"
 *
 * const Todo = Schema.Struct({ id: Schema.String, title: Schema.String })
 * const Message = UiSchema.TaggedEnum({
 *   ReorderedTodos: { from: Schema.Number, to: Schema.Number }
 * })
 *
 * const Todos = Html.component({
 *   name: "Todos",
 *   model: Schema.Struct({ todos: Schema.Array(Todo) }),
 *   message: Message
 * }).make({
 *   init: () => ({ todos: [{ id: "a", title: "Buy milk" }, { id: "b", title: "Walk dog" }] }),
 *   update: {
 *     ReorderedTodos: ($, { from, to }) => {
 *       const todos = [...$.model.todos]
 *       todos.splice(to, 0, ...todos.splice(from, 1))
 *       return { todos }
 *     }
 *   },
 *   view: (h, model) =>
 *     SortableList(h, {
 *       props: { items: model.todos.map((todo) => todo.id) },
 *       onEmit: ({ from, to }) => Message.ReorderedTodos({ from, to }),
 *       view: (sortableList) => {
 *         const { announcement } = sortableList
 *         const title = (id: string) => model.todos.find((todo) => todo.id === id)?.title
 *         return h.div(
 *           sortableList.list(h.ul).children(
 *             model.todos.map((todo) =>
 *               sortableList.item({ element: h.li, id: todo.id }).children(
 *                 sortableList.handle({ element: h.button, id: todo.id })
 *                   .attr("aria-label", `Reorder ${todo.title}`),
 *                 todo.title
 *               )
 *             )
 *           ),
 *           sortableList.status(h.div.class("sr-only")).children(
 *             announcement === undefined
 *               ? ""
 *               : `${title(announcement.id)}, ${announcement._tag}, ${announcement.position} of ${announcement.count}`
 *           )
 *         )
 *       }
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Todos, {}))
 * if (!/<button[^>]* aria-pressed="false"[^>]*aria-label="Reorder Buy milk"/.test(html)) {
 *   throw new Error("the handle isn't a toggle button")
 * }
 * if (!/class="sr-only"[^>]* role="status"/.test(html)) throw new Error("the status isn't a live region")
 * ```
 *
 * @stability experimental
 * @since 4.2.0
 */
import * as Schema from "../../Schema.ts"
import * as Html from "../html/Html.ts"
import * as UiSchema from "../UiSchema.ts"
import * as View from "../View.ts"
import { DirectionProvider } from "./DirectionProvider.ts"
import * as Sortable from "./internal/sortable.ts"
import * as ListNavigation from "./ListNavigation.ts"

/**
 * Configure row order, disabled state and orientation.
 *
 * **Details**
 *
 * - `items`: unique row IDs in render order. Required.
 * - `disabled`: disables every handle and stops drags and drops.
 * - `orientation`: `"vertical"` by default, which moves with Down and Up and
 *   splits rows into top and bottom halves for a drag, or `"horizontal"`.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const SortableListProps = Schema.Struct({
  items: Schema.Array(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  orientation: Schema.optional(ListNavigation.Orientation)
})

/**
 * The props of a `SortableList`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type SortableListProps = typeof SortableListProps.Type

/**
 * `Reordered` asks to move the row at `from` so that it ends up at `to`:
 * splice it out at `from` and back in at `to`. Nothing is emitted when the
 * row lands where it started.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const SortableListEvents = UiSchema.TaggedEnum({
  Reordered: { from: Schema.Number, to: Schema.Number }
})

/**
 * What a `SortableList` emits.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type SortableListEvents = typeof SortableListEvents.Type

/**
 * The row being moved: its `id`, its index `from`, and the index `to` it
 * would end up at.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface SortableListMove {
  readonly id: string
  readonly from: number
  readonly to: number
}

/**
 * What a `SortableList`'s `status` should say: `PickedUp` when a handle
 * picks a row up, `Moved` as the landing place changes, `Dropped` and
 * `Cancelled` once the move ends. `position` is 1-based: where the row would
 * land while it moves, and where it is after.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export interface SortableListAnnouncement {
  readonly _tag: "PickedUp" | "Moved" | "Dropped" | "Cancelled"
  readonly id: string
  readonly position: number
  readonly count: number
}

const engine = Sortable.make(
  "SortableList",
  (props: SortableListProps): Sortable.Board => ({
    lists: [{ id: "", items: props.items }],
    disabled: props.disabled === true,
    orientation: props.orientation ?? "vertical"
  }),
  ({ from, to }) => SortableListEvents.Reordered({ from: from.index, to: to.index })
)

/**
 * A headless sortable list. Call it with the consumer's `h`, the `props`,
 * `onEmit` for `Reordered`, and a `view` closure that draws
 * `sortableList.list` around one `sortableList.item` per id, each with a
 * `sortableList.handle` inside, and `sortableList.status` anywhere.
 *
 * **Details**
 *
 * The parts also return `moving`, the `SortableListMove` in progress or
 * `undefined`, `announcement`, a `SortableListAnnouncement` or `undefined`,
 * `dragging`, `disabled` and `orientation`. `preview` returns `undefined`
 * unless a pointer drag is running, so write
 * `sortableList.preview(h.div)?.children(...)`.
 *
 * Part attributes override those already set on the builder, including
 * attributes the part removes:
 *
 * - `list`: the data attributes above and `data-sortable-list`
 * - `item`: the data attributes above and `data-sortable-item`
 * - `handle`: `type="button"`, `disabled`, `aria-disabled` (removed),
 *   `aria-pressed` (`"true"` only on the row being moved by handle),
 *   `data-moving`, `data-disabled` and `data-sortable-handle`, and
 *   `touch-action: none` and `user-select: none` after the consumer's `style`
 * - `preview`: `popover="manual"`, `aria-hidden="true"`, and after the
 *   consumer's `style` its position, size, `margin: 0`,
 *   `pointer-events: none` and `translate`
 * - `status`: `role="status"`, `aria-live="polite"` and `aria-atomic="true"`
 *
 * The `data-sortable-*` attributes are how the pointer finds the rows. A
 * mount on `list` follows pointer drags and clicks. `list` handles
 * `focusout` and `mousedown`, and `handle` handles `click` and `keydown`.
 * Each is on a layer of its own, so the consumer's handlers still run.
 * `focusout`, `mousedown` and `keydown` are handled only during a move by
 * handle, so otherwise they reach the consumer's handlers on enclosing
 * elements. A drop on another list cancels. The list follows the nearest
 * `DirectionProvider` or, without one, the list's CSS `direction`.
 *
 * @stability experimental
 * @category components
 * @since 4.2.0
 */
export const SortableList = Html.component({
  name: "SortableList",
  props: SortableListProps,
  model: Sortable.Model,
  message: Sortable.Message,
  events: SortableListEvents,
  restore: false,
  reads: {
    direction: { provider: DirectionProvider, optional: true }
  }
}).make({
  init: Sortable.init,
  update: engine.update,
  subscriptions: engine.subscriptions,
  parts: (p, model) => {
    const { announcement, list, moving: move, root: _, ...parts } = engine.parts(p, model)
    const moving: SortableListMove | undefined = move === undefined
      ? undefined
      : { id: move.id, from: move.from.index, to: move.to.index }
    let announced: SortableListAnnouncement | undefined
    if (announcement !== undefined) {
      const { list: _list, ...rest } = announcement
      announced = rest
    }
    return {
      ...parts,
      moving,
      announcement: announced,
      list: View.wrapPart(
        list,
        <B extends View.PartTarget<string>>(element: B): ReturnType<B["attr"]> => list(element, "", true)
      )
    }
  }
})
