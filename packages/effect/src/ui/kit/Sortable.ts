/**
 * Moves rows between lists by pointer, for a board whose lists are drawn by
 * separate components. `TrackDrag` goes on an element around the lists and
 * reports `Started`, then `Over` and `Out` as the row moves, then
 * `Dropped` or `Cancelled`.
 *
 * **Details**
 *
 * Mark each list with `Sortable.list`, each row with `Sortable.item`, both
 * set to their id, and each row's drag handle with `Sortable.handle` set to
 * `""`. Ids must be unique among the lists, and among all rows.
 *
 * The module is pointer-only. It has no keyboard moves, focus handling or
 * announcements. When one view draws every list, use `SortableGroup`, or
 * `SortableList` for a single list, which add those.
 *
 * Dragging:
 *
 * - A finger or a pen drags from a handle. A mouse drags from anywhere in
 *   the row except a button, a link or a form control.
 * - A press becomes a drag after it moves 4px. The mount reports `Started`
 *   with the place the row is `from`.
 * - The mount hit-tests the pointer against the lists and reports `Over`
 *   with the place the row would land `to`, or `Out` when it is over no
 *   list. A list nested in a row belongs to that row, not to the board.
 * - Near the edge of a scrolling container or the window, the container
 *   scrolls.
 * - A release over a list away from `from` reports `Dropped`. Any other
 *   end reports `Cancelled`: a release outside every list or back at
 *   `from`, Escape, a cancelled pointer, a lost pointer capture, the
 *   window losing focus, or the row having left `from` during the drag.
 *   The click that follows a release is swallowed.
 * - Changed args cancel a drag in progress, so a model ends a drag by
 *   passing `disabled: true`.
 *
 * `from` and `to` follow the same rule as `SortableGroup`'s `Moved`:
 * remove the row at `from`, then insert it at `to`.
 *
 * Styling:
 *
 * While the row is dragged, the mount writes `--sortable-drag-x` and
 * `--sortable-drag-y` in px on it, so `translate: var(--sortable-drag-x,
 * 0px) var(--sortable-drag-y, 0px)` keeps it under the pointer. Give each
 * handle `touch-action: none`, since a finger's press would otherwise
 * scroll the page before the drag can start.
 *
 * **Example** (A board of separate column components)
 *
 * ```ts import.meta.vitest
 * import { Mount, UiSchema } from "effect/ui"
 * import { Html, HtmlServer } from "effect/ui/html"
 * import { Sortable } from "effect/ui/kit"
 * import { Effect, Schema } from "effect"
 *
 * const Cards = Schema.Struct({ id: Schema.String, cards: Schema.Array(Schema.String) })
 *
 * const Column = Html.component({
 *   name: "Column",
 *   props: Cards,
 *   model: Schema.Null,
 *   message: Schema.Never
 * }).make({
 *   init: () => null,
 *   update: ($) => $.model,
 *   view: (h) =>
 *     h.ul.attr(Sortable.list, h.props.id).children(
 *       h.props.cards.map((card) =>
 *         h.li.key(card).attr(Sortable.item, card).children(
 *           h.button.attr(Sortable.handle, "").style({ touchAction: "none" }).children("Move"),
 *           card
 *         )
 *       )
 *     )
 * })
 *
 * const BoardMessage = UiSchema.TaggedEnum({ Dragged: { event: Sortable.Event } })
 *
 * const move = (
 *   columns: ReadonlyArray<typeof Cards.Type>,
 *   from: Sortable.Place,
 *   to: Sortable.Place
 * ) => {
 *   const next = columns.map((column) => ({ ...column, cards: [...column.cards] }))
 *   const [card] = next.find((column) => column.id === from.list)!.cards.splice(from.index, 1)
 *   next.find((column) => column.id === to.list)!.cards.splice(to.index, 0, card!)
 *   return next
 * }
 *
 * const Board = Html.component({
 *   name: "Board",
 *   model: Schema.Struct({ columns: Schema.Array(Cards) }),
 *   message: BoardMessage
 * }).make({
 *   init: () => ({ columns: [{ id: "todo", cards: ["Write"] }, { id: "done", cards: [] }] }),
 *   update: {
 *     Dragged: ($, { event }) =>
 *       event._tag === "Dropped" ? { columns: move($.model.columns, event.from, event.to) } : $.model
 *   },
 *   view: (h, model) =>
 *     h.div
 *       .onMount(Sortable.TrackDrag({}).pipe(Mount.map((event) => BoardMessage.Dragged({ event }))))
 *       .children(model.columns.map((column) => Column(h, { key: column.id, props: column })))
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Board, {}))
 * if (!html.includes("data-sortable-list=\"done\"")) throw new Error("the columns aren't drawn")
 * ```
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Effect from "../../Effect.ts"
import * as Queue from "../../Queue.ts"
import * as Schema from "../../Schema.ts"
import * as Stream from "../../Stream.ts"
import * as Mount from "../Mount.ts"
import {
  type Drag,
  type DragOptions,
  followDrags,
  handleAttribute,
  itemAttribute,
  listAttribute,
  Place as PlaceSchema,
  samePlace
} from "./internal/sortableDrag.ts"
import * as ListNavigation from "./ListNavigation.ts"

/**
 * The attribute that marks a list, set to the list's id.
 *
 * @stability unstable
 * @category constants
 * @since 4.2.0
 */
export const list = listAttribute

/**
 * The attribute that marks a row, set to the row's id.
 *
 * @stability unstable
 * @category constants
 * @since 4.2.0
 */
export const item = itemAttribute

/**
 * The attribute that marks a row's drag handle, set to `""`.
 *
 * @stability unstable
 * @category constants
 * @since 4.2.0
 */
export const handle = handleAttribute

/**
 * A place in a list: the list's id and an index in it.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const Place = PlaceSchema

/**
 * A place in a list: the list's id and an index in it.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type Place = typeof Place.Type

/**
 * Reports `Started` when a press becomes a drag, `Over` and `Out` as the
 * row moves over a list or out of every list, and `Dropped` or `Cancelled`
 * when it ends. Only `Dropped` moves the row.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const Event = Schema.Union([
  Schema.TaggedStruct("Started", { id: Schema.String, from: Place }),
  Schema.TaggedStruct("Over", { id: Schema.String, to: Place }),
  Schema.TaggedStruct("Out", { id: Schema.String }),
  Schema.TaggedStruct("Dropped", { id: Schema.String, from: Place, to: Place }),
  Schema.TaggedStruct("Cancelled", { id: Schema.String })
])

/**
 * What `TrackDrag` reports about a drag.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type Event = typeof Event.Type

/**
 * Options for `TrackDrag`.
 *
 * **Details**
 *
 * - `disabled`: no drag starts, and one in progress is cancelled.
 * - `orientation`: how rows are laid out in a list, `"vertical"` by
 *   default. A horizontal list follows its CSS `direction`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const TrackDragArgs = Schema.Struct({
  disabled: Schema.optional(Schema.Boolean),
  orientation: Schema.optional(ListNavigation.Orientation)
})

/**
 * The args of `TrackDrag`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type TrackDragArgs = typeof TrackDragArgs.Type

const sameArgs = Schema.toEquivalence(TrackDragArgs)

const optionsOf = (args: TrackDragArgs): DragOptions => ({
  disabled: args.disabled === true,
  horizontal: args.orientation === "horizontal"
})

const eventOf = (drag: Drag): Event => {
  switch (drag._tag) {
    case "Started":
      return { _tag: "Started", id: drag.id, from: drag.from }
    case "Dropped": {
      const { at, from, id, to } = drag
      // Rows moved under the drag would make `from` name another row.
      return at === undefined || !samePlace(at, from) || samePlace(from, to)
        ? { _tag: "Cancelled", id }
        : { _tag: "Dropped", id, from, to }
    }
    default:
      return drag
  }
}

/**
 * Returns a stream that tracks drags of the rows in the lists under `node`
 * while running. Without `changes`, it uses fixed args; otherwise, changed
 * args cancel any drag in progress.
 *
 * **Details**
 *
 * An element takes one mount. To combine drag tracking with other behavior,
 * merge this stream with your own inside a `Mount.makeStream` body.
 *
 * @stability unstable
 * @category mounts
 * @since 4.2.0
 */
export const trackDrag = (
  node: HTMLElement,
  args: TrackDragArgs,
  changes?: Stream.Stream<TrackDragArgs>
): Stream.Stream<Event> =>
  Stream.callback<Event>((queue) => {
    let current = args
    let options = optionsOf(args)
    return Effect.acquireRelease(
      Effect.sync(() => followDrags(node, () => options, (drag) => Queue.offerUnsafe(queue, eventOf(drag)))).pipe(
        Effect.tap((drags) =>
          changes === undefined
            ? Effect.void
            : Effect.forkScoped(Stream.runForEach(changes, (next) =>
              Effect.sync(() => {
                if (sameArgs(next, current)) return
                current = next
                options = optionsOf(next)
                drags.cancel()
              })))
        )
      ),
      (drags) => Effect.sync(() => drags.stop())
    )
  })

/**
 * Tracks pointer drags of the rows in the lists under an element and
 * reports `Event`s. Attach it with `onMount` and map each event to a
 * component message.
 *
 * **Details**
 *
 * Pointer movement updates the row's CSS variables without rendering the
 * component. Changed args cancel any drag in progress. See the module
 * documentation for marking lists, rows and handles, and for styling.
 *
 * In a `Scene`, simulate a drag event with `mounted(Sortable.TrackDrag, event)`.
 *
 * @stability unstable
 * @category mounts
 * @since 4.2.0
 */
export const TrackDrag = Mount.makeStream("TrackDrag", {
  args: TrackDragArgs
}, trackDrag)
