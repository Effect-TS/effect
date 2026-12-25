/**
 * Tracks pointer drags within and between lists, including lists rendered
 * by separate components. Attach `TrackDrag` around the lists and handle
 * `Dropped` to update the app's row order.
 *
 * **Details**
 *
 * This module provides pointer dragging only. Use `SortableGroup` when one
 * view renders every list, or `SortableList` for a single list, to include
 * keyboard moves, focus handling and announcements.
 *
 * Mark lists with `Sortable.list` and rows with `Sortable.item`, each set
 * to its id. Mark drag handles with `Sortable.handle` set to `""`.
 * List ids must be unique, as must row ids across all lists.
 * Nested lists inside rows are excluded from the surrounding board.
 *
 * Dragging:
 *
 * - Touch and pen drags start on handles. Mouse drags also start on the
 *   row body, outside buttons, links and form controls.
 * - After 4px of movement, `Started` reports the row's source `from`.
 *   `Over` reports a new insertion position `to`; `Out` reports leaving
 *   all visible lists.
 * - Dragging near a scrolling container's edge or the viewport edge scrolls it
 *   along the orientation, and across it only when lists or wrapped lines sit
 *   apart that way.
 * - Releasing over a list at a position other than `from` reports `Dropped`,
 *   provided the original row element still has the same id and is at `from`.
 *   Otherwise, the release reports `Cancelled`.
 * - Escape, pointer cancellation, loss of pointer capture and window blur
 *   cancel a drag. Changed args also cancel it; set `disabled: true` to
 *   cancel from the model and prevent new drags.
 *
 * The tracker suppresses the click after a drag's release, including after
 * Escape or changed args cancel it. Presses below the drag threshold keep
 * their ordinary click behavior.
 *
 * Handle `Dropped` by removing the row at `from`, then inserting it at
 * `to`, as with `SortableGroup`'s `Moved`. The tracker does not update
 * the app's state.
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
 * @stability experimental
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
 * @stability experimental
 * @category constants
 * @since 4.2.0
 */
export const list = listAttribute

/**
 * The attribute that marks a row, set to the row's id.
 *
 * @stability experimental
 * @category constants
 * @since 4.2.0
 */
export const item = itemAttribute

/**
 * The attribute that marks a row's drag handle, set to `""`.
 *
 * @stability experimental
 * @category constants
 * @since 4.2.0
 */
export const handle = handleAttribute

/**
 * A place in a list: the list's id and an index in it.
 *
 * @stability experimental
 * @category schemas
 * @since 4.2.0
 */
export const Place = PlaceSchema

/**
 * A place in a list: the list's id and an index in it.
 *
 * @stability experimental
 * @category models
 * @since 4.2.0
 */
export type Place = typeof Place.Type

/**
 * Reports `Started` when a press becomes a drag, `Over` and `Out` as the
 * row moves over a list or out of every list, and `Dropped` or `Cancelled`
 * when it ends. Handle `Dropped` to update the app's row order.
 *
 * @stability experimental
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
 * @stability experimental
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
 *   default. A horizontal list follows its CSS `direction` and can wrap
 *   onto several lines, as in a grid.
 *
 * @stability experimental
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
 * @stability experimental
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
      // A changed source would make the consumer splice out the wrong row.
      return at === undefined || !samePlace(at, from) || samePlace(from, to)
        ? { _tag: "Cancelled", id }
        : { _tag: "Dropped", id, from, to }
    }
    default:
      return drag
  }
}

/**
 * Returns a stream of pointer drag events for lists under `node`. Tracking
 * starts when the stream runs and stops when it closes. Without `changes`,
 * args stay fixed; each distinct args value cancels any active drag.
 *
 * **Details**
 *
 * An element takes one mount. To combine drag tracking with other behavior,
 * merge this stream with your own inside a `Mount.makeStream` body.
 *
 * @stability experimental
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
 * @stability experimental
 * @category mounts
 * @since 4.2.0
 */
export const TrackDrag = Mount.makeStream("TrackDrag", {
  args: TrackDragArgs
}, trackDrag)
