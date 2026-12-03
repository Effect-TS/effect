// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { type Component, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { SortableGroup } from "effect/ui/kit"
import { activate, byId, container, key, layout, pointer, press, tick } from "./utils/document.ts"

const Place = Schema.Struct({ list: Schema.String, index: Schema.Number })
const Column = Schema.Struct({ id: Schema.String, cards: Schema.Array(Schema.String) })
type Column = typeof Column.Type
const Move = Schema.Struct({ id: Schema.String, from: Place, to: Place })
type Move = typeof Move.Type

const Message = UiSchema.TaggedEnum({ Moved: { move: Move } })

const moveCard = (columns: ReadonlyArray<Column>, { from, to }: Move) => {
  const next = columns.map((column) => ({ ...column, cards: [...column.cards] }))
  const [card] = next.find((column) => column.id === from.list)!.cards.splice(from.index, 1)
  next.find((column) => column.id === to.list)!.cards.splice(to.index, 0, card!)
  return next
}

const announce = (
  announcement: Component.Headless.Parts<typeof SortableGroup>["announcement"]
): string =>
  announcement === undefined
    ? ""
    : `${announcement.id} ${announcement._tag} ${announcement.list} ${announcement.position} of ${announcement.count}`

const Board = Html.component({
  name: "Board",
  model: Schema.Struct({
    columns: Schema.Array(Column),
    moves: Schema.Array(Move)
  }),
  message: Message
}).make({
  init: () => ({
    columns: [
      { id: "todo", cards: ["a", "b"] },
      { id: "doing", cards: [] },
      { id: "done", cards: ["c", "d"] }
    ],
    moves: []
  }),
  update: {
    Moved: ($, { move }) =>
      $.evolve({
        columns: moveCard($.model.columns, move),
        moves: [...$.model.moves, move]
      })
  },
  view: (h, model) =>
    SortableGroup(h, {
      props: {
        lists: model.columns.map((column) => ({ id: column.id, items: column.cards }))
      },
      onEmit: {
        Moved: ({ from, id, to }) => Message.Moved({ move: { id, from, to } })
      },
      view: (sortable) =>
        sortable.root(h.div).children(
          model.columns.map((column) =>
            sortable.list({ element: h.ul.attr("id", column.id), id: column.id }).children(
              column.cards.map((card) =>
                sortable.item({ element: h.li.attr("id", card), id: card }).children(
                  sortable.handle({
                    element: h.button.attr("id", `handle-${card}`),
                    id: card
                  }).children(card)
                )
              )
            )
          ),
          sortable.status(h.div.attr("id", "status")).children(
            announce(sortable.announcement)
          )
        )
    })
})

const cards = (model: { readonly columns: ReadonlyArray<Column> } | undefined) =>
  Object.fromEntries(model!.columns.map((column) => [column.id, column.cards]))

describe("SortableGroup in a document", { concurrent: false }, () => {
  it.effect("a touch drag moves a row into an empty list and between the rows of another", () =>
    Effect.gen(function*() {
      const app = yield* container
      const root = yield* BrowserHost.mountEffect(Board, {}, app)
      yield* tick

      // Three columns side by side; rows are 40px tall.
      const place = yield* layout
      const lay = () =>
        root.model()!.columns.forEach((column, at) => {
          const left = 100 + 120 * at
          place(byId(column.id), left, 200, 100, 200)
          column.cards.forEach((card, row) => place(byId(card), left, 200 + 40 * row, 100, 40))
        })
      lay()

      const handleA = byId("handle-a")
      pointer(handleA, "pointerdown", 150, 220)
      pointer(handleA, "pointermove", 270, 260)
      yield* tick
      assert.isTrue(byId("doing").hasAttribute("data-drop-target"))
      pointer(handleA, "pointerup", 270, 260)
      yield* tick
      assert.isFalse(byId("doing").hasAttribute("data-drop-target"))

      // Between the midpoints of "c" (220) and "d" (260).
      lay()
      const handleB = byId("handle-b")
      pointer(handleB, "pointerdown", 150, 220)
      pointer(handleB, "pointermove", 390, 240)
      yield* tick
      assert.strictEqual(byId("d").getAttribute("data-drop-position"), "before")
      pointer(handleB, "pointerup", 390, 240)
      yield* tick
      assert.deepStrictEqual(root.model()?.moves, [
        { id: "a", from: { list: "todo", index: 0 }, to: { list: "doing", index: 0 } },
        { id: "b", from: { list: "todo", index: 0 }, to: { list: "done", index: 1 } }
      ])

      // The app moves "a" into "done" mid-drag, which draws a new row for it.
      // Released where it already is, it stays put.
      lay()
      pointer(byId("handle-a"), "pointerdown", 270, 220)
      pointer(byId("handle-a"), "pointermove", 270, 260)
      const sent = { id: "a", from: { list: "doing", index: 0 }, to: { list: "done", index: 0 } }
      root.send(Message.Moved({ move: sent }))
      yield* tick
      lay()
      pointer(byId("handle-a"), "pointermove", 390, 240)
      pointer(byId("handle-a"), "pointerup", 390, 240)
      yield* tick
      assert.deepStrictEqual(root.model()?.moves.at(-1), sent)
      assert.deepStrictEqual(cards(root.model()).done, ["a", "c", "b", "d"])
    }).pipe(Effect.scoped))

  it.effect("keys move a row across lists with announcements and keep its handle focused; a tap on an empty list drops there", () =>
    Effect.gen(function*() {
      const app = yield* container
      const root = yield* BrowserHost.mountEffect(Board, {}, app)
      yield* tick
      const status = () => byId("status").textContent

      const handleA = byId("handle-a")
      handleA.focus()
      activate(handleA)
      yield* tick
      assert.strictEqual(status(), "a PickedUp todo 1 of 2")

      // The cross axis moves between lists, keeping the index where it can.
      key(handleA, "ArrowRight")
      yield* tick
      assert.strictEqual(status(), "a Moved doing 1 of 1")
      assert.isTrue(byId("doing").hasAttribute("data-drop-target"))
      key(handleA, "ArrowRight")
      key(handleA, "ArrowDown")
      yield* tick
      assert.strictEqual(status(), "a Moved done 2 of 3")
      assert.strictEqual(byId("d").getAttribute("data-drop-position"), "before")

      activate(handleA)
      yield* tick
      assert.deepStrictEqual(cards(root.model()), { todo: ["b"], doing: [], done: ["c", "a", "d"] })
      assert.strictEqual(status(), "a Dropped done 2 of 3")
      assert.strictEqual(document.activeElement, byId("handle-a"))
      assert.strictEqual(document.activeElement?.closest("ul")?.id, "done")

      // An iOS tap blurs the focused handle before the click lands.
      const handleB = byId("handle-b")
      press(handleB, "touch")
      activate(handleB, "touch")
      yield* tick
      assert.strictEqual(status(), "b PickedUp todo 1 of 1")
      const doing = byId("doing")
      press(doing, "touch")
      doing.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))
      document.activeElement!.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: null })
      )
      activate(doing, "touch")
      yield* tick
      assert.deepStrictEqual(root.model()?.moves.at(-1), {
        id: "b",
        from: { list: "todo", index: 0 },
        to: { list: "doing", index: 0 }
      })
    }).pipe(Effect.scoped))

  it.effect("a drag near the bottom of a short scroller outside the group's shadow root scrolls it down", () =>
    Effect.gen(function*() {
      // A 40px scroller around a shadow root, holding 200px of content.
      const scroller = yield* container
      scroller.style.overflowY = "auto"
      let scrolledTo = 0
      Object.defineProperties(scroller, {
        clientHeight: { value: 40 },
        scrollHeight: { value: 200 },
        scrollTop: { get: () => scrolledTo }
      })
      scroller.scrollBy = ((_x: number, y: number) => {
        scrolledTo = Math.min(160, Math.max(0, scrolledTo + y))
      }) as typeof scroller.scrollBy
      const frames: Array<FrameRequestCallback> = []
      const requestFrame = window.requestAnimationFrame
      window.requestAnimationFrame = (frame) => frames.push(frame)
      yield* Effect.addFinalizer(() => Effect.sync(() => (window.requestAnimationFrame = requestFrame)))
      const shadow = scroller.attachShadow({ mode: "open" })
      shadow.elementsFromPoint = () => []
      yield* BrowserHost.mountEffect(Board, {}, shadow.appendChild(document.createElement("div")))
      yield* tick

      const place = yield* layout
      place(scroller, 0, 0, 200, 40)
      const handleA = byId("handle-a", shadow as unknown as Document)
      pointer(handleA, "pointerdown", 100, 10)
      pointer(handleA, "pointermove", 100, 39)
      frames.shift()!(0)
      assert.strictEqual(scrolledTo, 19)
      // The row keeps up with the content that scrolled under it.
      assert.strictEqual(byId("a", shadow as unknown as Document).style.getPropertyValue("--sortable-drag-y"), "48px")
      pointer(handleA, "pointerup", 100, 39)
    }).pipe(Effect.scoped))
})
