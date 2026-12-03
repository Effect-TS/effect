// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Sortable } from "effect/ui/kit"
import { byId, container, layout, pointer, tick } from "./utils/document.ts"

// Each column is a component of its own, so no single view draws the board.
const Column = Html.component({
  name: "Column",
  props: Schema.Struct({ id: Schema.String, cards: Schema.Array(Schema.String) }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.ul.attr("id", h.props.id).attr(Sortable.list, h.props.id).children(
      h.props.cards.map((card) =>
        h.li.key(card).attr("id", card).attr(Sortable.item, card).children(
          h.button
            .attr("id", `handle-${card}`)
            .attr(Sortable.handle, "")
            .style({ touchAction: "none" })
            .children(card)
        )
      )
    )
})

const Columns = Schema.Array(Schema.Struct({ id: Schema.String, cards: Schema.Array(Schema.String) }))
type Columns = typeof Columns.Type

const Message = UiSchema.TaggedEnum({ Dragged: { event: Sortable.Event }, Locked: {} })

const moveCard = (columns: Columns, from: Sortable.Place, to: Sortable.Place): Columns => {
  const next = columns.map((column) => ({ ...column, cards: [...column.cards] }))
  const [card] = next.find((column) => column.id === from.list)!.cards.splice(from.index, 1)
  next.find((column) => column.id === to.list)!.cards.splice(to.index, 0, card!)
  return next
}

const Board = Html.component({
  name: "Board",
  model: Schema.Struct({ columns: Columns, log: Schema.Array(Schema.String), locked: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({
    columns: [
      { id: "todo", cards: ["a", "b"] },
      { id: "doing", cards: [] },
      { id: "done", cards: ["c", "d"] }
    ],
    log: [],
    locked: false
  }),
  update: {
    Dragged: ($, { event }) =>
      $.evolve({
        columns: event._tag === "Dropped" ? moveCard($.model.columns, event.from, event.to) : $.model.columns,
        log: [...$.model.log, event._tag + ":" + event.id]
      }),
    Locked: ($) => $.evolve({ locked: true })
  },
  view: (h, model) =>
    h.div
      .onMount(Sortable.TrackDrag({ disabled: model.locked }).pipe(Mount.map((event) => Message.Dragged({ event }))))
      .children(model.columns.map((column) => Column(h, { key: column.id, props: column })))
})

describe("Sortable in a document", { concurrent: false }, () => {
  it.effect("TrackDrag moves rows between lists drawn by separate components, and a release at the start cancels", () =>
    Effect.gen(function*() {
      const app = yield* container
      const root = yield* BrowserHost.mountEffect(Board, {}, app)
      yield* tick
      const cards = () => Object.fromEntries(root.model()!.columns.map((column) => [column.id, column.cards]))

      // Three columns side by side; rows are 40px tall.
      const place = yield* layout
      const lay = () =>
        root.model()!.columns.forEach((column, at) => {
          const left = 100 + 120 * at
          place(byId(column.id), left, 200, 100, 200)
          column.cards.forEach((card, row) => place(byId(card), left, 200 + 40 * row, 100, 40))
        })
      lay()

      // Into the empty column.
      const handleA = byId("handle-a")
      pointer(handleA, "pointerdown", 150, 220)
      pointer(handleA, "pointermove", 270, 260)
      yield* tick
      // The row follows the finger.
      assert.strictEqual(byId("a").style.getPropertyValue("--sortable-drag-x"), "120px")
      pointer(handleA, "pointerup", 270, 260)
      yield* tick
      assert.deepStrictEqual(root.model()!.log, ["Started:a", "Over:a", "Dropped:a"])
      assert.deepStrictEqual(cards(), { todo: ["b"], doing: ["a"], done: ["c", "d"] })

      // Between the midpoints of "c" (220) and "d" (260).
      lay()
      const handleB = byId("handle-b")
      pointer(handleB, "pointerdown", 150, 220)
      pointer(handleB, "pointermove", 390, 240)
      pointer(handleB, "pointerup", 390, 240)
      yield* tick
      assert.deepStrictEqual(cards(), { todo: [], doing: ["a"], done: ["c", "b", "d"] })

      // Out of every list and back: a release where the row started is no move.
      lay()
      const handleC = byId("handle-c")
      pointer(handleC, "pointerdown", 390, 210)
      pointer(handleC, "pointermove", 600, 210)
      yield* tick
      assert.strictEqual(root.model()!.log.at(-1), "Out:c")
      pointer(handleC, "pointermove", 390, 212)
      pointer(handleC, "pointerup", 390, 212)
      yield* tick
      assert.strictEqual(root.model()!.log.at(-1), "Cancelled:c")
      assert.deepStrictEqual(cards(), { todo: [], doing: ["a"], done: ["c", "b", "d"] })

      // Rows reordered under a drag would make its `from` name another row,
      // so its release cancels.
      lay()
      pointer(handleC, "pointerdown", 390, 210)
      pointer(handleC, "pointermove", 150, 220)
      root.send(Message.Dragged({
        event: { _tag: "Dropped", id: "b", from: { list: "done", index: 1 }, to: { list: "done", index: 0 } }
      }))
      yield* tick
      pointer(handleC, "pointerup", 150, 220)
      yield* tick
      assert.strictEqual(root.model()!.log.at(-1), "Cancelled:c")
      assert.deepStrictEqual(cards(), { todo: [], doing: ["a"], done: ["b", "c", "d"] })

      // Changed args cancel a drag, and its release still doesn't click.
      lay()
      // "a" is drawn by another column now.
      const movedA = byId("handle-a")
      let clicks = 0
      movedA.addEventListener("click", () => clicks++)
      pointer(movedA, "pointerdown", 270, 210)
      pointer(movedA, "pointermove", 270, 300)
      root.send(Message.Locked())
      yield* tick
      assert.strictEqual(root.model()!.log.at(-1), "Cancelled:a")
      pointer(movedA, "pointerup", 270, 300)
      movedA.dispatchEvent(new PointerEvent("click", { bubbles: true, cancelable: true, detail: 1 }))
      assert.strictEqual(clicks, 0)
    }).pipe(Effect.scoped))
})
