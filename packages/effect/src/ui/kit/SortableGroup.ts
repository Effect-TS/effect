/**
 * Headless sortable lists that exchange rows, such as the columns of a
 * board. Rows move by pointer, keyboard or handle taps within a list and
 * between lists, including into an empty one. The consumer owns the rows:
 * `SortableGroup` emits `Moved { id, from, to }` and renders the lists supplied
 * in `lists`.
 *
 * **Details**
 *
 * It moves rows the way `SortableList` does, so see that module for
 * dragging, styling and the keys within a list. A `SortableList` is the
 * same component with one list.
 *
 * Anatomy:
 *
 * | Part      | Element                                          |
 * | :-------- | :----------------------------------------------- |
 * | `root`    | any element around every list                    |
 * | `list`    | any element, one per entry in `lists`, drawn even when empty |
 * | `item`    | any element, one per row                         |
 * | `handle`  | `<button>`, one in each item                       |
 * | `preview` | any element, drawn during a pointer drag         |
 * | `status`  | any element, a polite live region                |
 *
 * `list`, `item` and `handle` take `{ element, id }`. Row ids are unique across
 * the group, and an unknown list or row id fails the render.
 *
 * Moving between lists:
 *
 * - An empty list takes rows because its `list` part is drawn. Give it a
 *   size, so the pointer can be over it.
 * - The list a row would land in gets `data-drop-target`. The row it
 *   would land next to gets `data-drop-position`, `"before"` or `"after"`.
 * - With vertical lists, Right and Left (swapped in a right-to-left
 *   layout) move the landing place to the next or previous list at the same
 *   index, or its end. With horizontal lists, Down and Up do.
 * - During a move by handle, a click in a list but not on a row drops the
 *   row at the end of that list, which gives an empty list a tap and screen
 *   reader target.
 * - A move by handle focuses the row's handle in its new list.
 *
 * Announcements also carry the `list` the row would land in, or is in, and
 * `position` and `count` count the rows of that list with the moved one.
 *
 * **Example** (A board with three columns)
 *
 * ```ts import.meta.vitest
 * import { UiSchema } from "effect/ui"
 * import { Html, HtmlServer } from "effect/ui/html"
 * import { SortableGroup } from "effect/ui/kit"
 * import { Effect, Schema } from "effect"
 *
 * const Column = Schema.Struct({ id: Schema.String, cards: Schema.Array(Schema.String) })
 * const Place = Schema.Struct({ list: Schema.String, index: Schema.Number })
 * const Message = UiSchema.TaggedEnum({
 *   MovedCard: { from: Place, to: Place }
 * })
 *
 * const Board = Html.component({
 *   name: "Board",
 *   model: Schema.Struct({ columns: Schema.Array(Column) }),
 *   message: Message
 * }).make({
 *   init: () => ({
 *     columns: [
 *       { id: "todo", cards: ["Write", "Test"] },
 *       { id: "doing", cards: [] },
 *       { id: "done", cards: ["Plan"] }
 *     ]
 *   }),
 *   update: {
 *     MovedCard: ($, { from, to }) => {
 *       const columns = $.model.columns.map((column) => ({ ...column, cards: [...column.cards] }))
 *       const [card] = columns.find((column) => column.id === from.list)!.cards.splice(from.index, 1)
 *       columns.find((column) => column.id === to.list)!.cards.splice(to.index, 0, card!)
 *       return { columns }
 *     }
 *   },
 *   view: (h, model) =>
 *     SortableGroup(h, {
 *       props: { lists: model.columns.map((column) => ({ id: column.id, items: column.cards })) },
 *       onEmit: ({ from, to }) => Message.MovedCard({ from, to }),
 *       view: (sortable) => {
 *         const { announcement } = sortable
 *         return sortable.root(h.div.class("board")).children(
 *           model.columns.map((column) =>
 *             sortable.list({ element: h.ul.attr("aria-label", column.id), id: column.id }).children(
 *               column.cards.map((card) =>
 *                 sortable.item({ element: h.li, id: card }).children(
 *                   sortable.handle({ element: h.button, id: card }).attr("aria-label", "Move " + card),
 *                   card
 *                 )
 *               )
 *             )
 *           ),
 *           sortable.preview(h.div.class("card"))?.children(sortable.moving?.id ?? ""),
 *           sortable.status(h.div.class("sr-only")).children(
 *             announcement === undefined
 *               ? ""
 *               : announcement.id + ", " + announcement._tag + ", " + announcement.list + ", " +
 *                 announcement.position + " of " + announcement.count
 *           )
 *         )
 *       }
 *     })
 * })
 *
 * const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Board, {}))
 * if (!html.includes('aria-label="doing"')) throw new Error("the empty list isn't drawn")
 * ```
 *
 * @stability unstable
 * @since 4.2.0
 */
import * as Schema from "../../Schema.ts"
import * as Html from "../html/Html.ts"
import * as UiSchema from "../UiSchema.ts"
import * as View from "../View.ts"
import { DirectionProvider } from "./DirectionProvider.ts"
import type { Keyed } from "./internal/attributes.ts"
import * as Sortable from "./internal/sortable.ts"
import * as ListNavigation from "./ListNavigation.ts"

/**
 * Configure the lists, disabled state and orientation.
 *
 * **Details**
 *
 * - `lists`: each list's `id` and its row ids in render order. Required.
 * - `disabled`: disables every handle and stops drags and drops.
 * - `orientation`: how rows run within a list, `"vertical"` by default or
 *   `"horizontal"`.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const SortableGroupProps = Schema.Struct({
  lists: Schema.Array(Schema.Struct({ id: Schema.String, items: Schema.Array(Schema.String) })),
  disabled: Schema.optional(Schema.Boolean),
  orientation: Schema.optional(ListNavigation.Orientation)
})

/**
 * The props of a `SortableGroup`.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type SortableGroupProps = typeof SortableGroupProps.Type

/**
 * A place in a group: a list's `id` and an `index` in it.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const SortableGroupPlace = Sortable.Place

/**
 * A place in a group.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type SortableGroupPlace = typeof SortableGroupPlace.Type

/**
 * `Moved` asks to move row `id`: splice it out of `from.list` at `from.index`,
 * then into `to.list` at `to.index`. Nothing is emitted when the row lands
 * where it started.
 *
 * @stability unstable
 * @category schemas
 * @since 4.2.0
 */
export const SortableGroupEvents = UiSchema.TaggedEnum({
  Moved: { id: Schema.String, from: SortableGroupPlace, to: SortableGroupPlace }
})

/**
 * What a `SortableGroup` emits.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export type SortableGroupEvents = typeof SortableGroupEvents.Type

/**
 * The row being moved: its `id`, the place it is `from`, and the place
 * `to` it would end up at.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface SortableGroupMove {
  readonly id: string
  readonly from: SortableGroupPlace
  readonly to: SortableGroupPlace
}

/**
 * What a `SortableGroup`'s `status` should say, as for `SortableList`, with
 * the `list` the row would land in while it moves and is in after.
 * `position` is 1-based and `count` includes the moved row.
 *
 * @stability unstable
 * @category models
 * @since 4.2.0
 */
export interface SortableGroupAnnouncement {
  readonly _tag: "PickedUp" | "Moved" | "Dropped" | "Cancelled"
  readonly id: string
  readonly list: string
  readonly position: number
  readonly count: number
}

const engine = Sortable.make(
  "SortableGroup",
  (props: SortableGroupProps): Sortable.Board => ({
    lists: props.lists,
    disabled: props.disabled === true,
    orientation: props.orientation ?? "vertical"
  }),
  SortableGroupEvents.Moved
)

/**
 * A headless group of sortable lists. Call it with the consumer's `h`, the
 * `props`, `onEmit` for `Moved`, and a `view` closure that draws
 * `sortable.root` around one `sortable.list` per list, each with its rows.
 *
 * **Details**
 *
 * The parts also return `moving`, the `SortableGroupMove` in progress or
 * `undefined`, `announcement`, `dragging`, `disabled` and `orientation`.
 *
 * Part attributes override those already set on the builder:
 *
 * - `root`: `data-orientation`, `data-moving`, `data-dragging` and
 *   `data-disabled`
 * - `list`: the same, `data-drop-target` and `data-sortable-list`
 * - `item`, `handle`, `preview` and `status`: as for `SortableList`
 *
 * `root` tracks pointer drags and handles `focusout` during a move by
 * handle, so focus can move between lists. `list` handles `mousedown`
 * during a move by handle. The group follows the nearest `DirectionProvider`
 * or, without one, the root's CSS `direction`.
 *
 * @stability unstable
 * @category components
 * @since 4.2.0
 */
export const SortableGroup = Html.component({
  name: "SortableGroup",
  props: SortableGroupProps,
  model: Sortable.Model,
  message: Sortable.Message,
  events: SortableGroupEvents,
  restore: false,
  reads: {
    provider: { owner: DirectionProvider, optional: true }
  }
}).make({
  init: Sortable.init,
  update: engine.update,
  subscriptions: engine.subscriptions,
  parts: (p, model) => {
    const { announcement, list, move, ...parts } = engine.parts(p, model)
    const moving: SortableGroupMove | undefined = move === undefined
      ? undefined
      : { id: move.id, from: move.from, to: move.to }
    const announced: SortableGroupAnnouncement | undefined = announcement
    return {
      ...parts,
      moving,
      announcement: announced,
      list: View.wrapPart(
        list,
        <B extends Keyed<string>>(
          { element, id }: { readonly element: B; readonly id: string }
        ): ReturnType<B["attr"]> => list(element.key(id), id, false)
      )
    }
  }
})
