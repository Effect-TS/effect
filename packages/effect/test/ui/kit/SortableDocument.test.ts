// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema, Stream } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Sortable } from "effect/ui/kit"
import { activate, byId, container, layout, pointer, tick } from "./utils/document.ts"

const Cards = Schema.Struct({ id: Schema.String, cards: Schema.Array(Schema.String) })

// Each column is a component of its own, so no single view draws the board.
const Column = Html.component({
  name: "Column",
  props: Cards,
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

const Columns = Schema.Array(Cards)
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

// A horizontal list of tiles followed by `trackDrag`, with how each drag ended.
const tileList = Effect.fnUntraced(function*(ids: ReadonlyArray<string>) {
  const app = yield* container
  const list = app.appendChild(document.createElement("ul"))
  list.setAttribute(Sortable.list, "tiles")
  const tiles = ids.map((id) => {
    const tile = list.appendChild(document.createElement("li"))
    tile.setAttribute(Sortable.item, id)
    return tile
  })
  const place = yield* layout
  const ends: Array<Sortable.Event> = []
  yield* Effect.forkScoped(
    Stream.runForEach(Sortable.trackDrag(list, { orientation: "horizontal" }), (event) =>
      Effect.sync(() => {
        if (event._tag === "Dropped" || event._tag === "Cancelled") ends.push(event)
      }))
  )
  yield* tick
  return { app, ends, list, place, tiles }
})

// A mouse drag of `tile` from one point to another, released there.
const drag = (tile: Element, from: readonly [number, number], to: readonly [number, number]) => {
  pointer(tile, "pointerdown", ...from, "mouse")
  pointer(tile, "pointermove", ...to, "mouse")
  pointer(tile, "pointerup", ...to, "mouse")
}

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
      pointer(handleA, "pointerup", 270, 260)
      yield* tick
      assert.deepStrictEqual(root.model()!.log, ["Started:a", "Over:a", "Dropped:a"])
      assert.deepStrictEqual(cards(), { todo: ["b"], doing: ["a"], done: ["c", "d"] })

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

      // Rows reordered under a drag would make its `from` name another row,
      // so its release cancels.
      lay()
      pointer(handleC, "pointerdown", 390, 210)
      pointer(handleC, "pointermove", 150, 220)
      root.send(Message.Dragged({
        event: { _tag: "Dropped", id: "b", from: { list: "todo", index: 0 }, to: { list: "done", index: 0 } }
      }))
      yield* tick
      pointer(handleC, "pointerup", 150, 220)
      yield* tick
      assert.strictEqual(root.model()!.log.at(-1), "Cancelled:c")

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
      activate(movedA, "touch")
      assert.strictEqual(clicks, 0)
    }).pipe(Effect.scoped))

  it.effect("horizontal trackDrag drops onto the target row of a wrapped grid", () =>
    Effect.gen(function*() {
      const { ends, list, place, tiles } = yield* tileList(Array.from({ length: 20 }, (_, i) => `tile-${i}`))
      // 20 tiles (100x100px, 8px gap) wrapped across 4 rows of 6 columns:
      // 0-5, 6-11, 12-17, 18-19.
      place(list, 0, 0, 640, 424)
      tiles.forEach((tile, i) => place(tile, (i % 6) * 108, Math.floor(i / 6) * 108, 100, 100))

      // Drag tile 0 onto the left half of tile 14 (third row, third column).
      drag(tiles[0], [50, 50], [230, 260])
      yield* tick

      assert.deepStrictEqual(ends, [{
        _tag: "Dropped",
        id: "tile-0",
        from: { list: "tiles", index: 0 },
        to: { list: "tiles", index: 13 }
      }])
    }))

  it.effect("horizontal trackDrag keeps a row alone on its line in place, and mirrors lines from right to left", () =>
    Effect.gen(function*() {
      const { ends, list, place, tiles: [a, b, c] } = yield* tileList(["a", "b", "c"])
      list.style.direction = "rtl"
      // Two lines from the right: a and b, then c alone.
      place(list, 0, 0, 208, 208)
      place(a, 108, 0, 100, 100)
      place(b, 0, 0, 100, 100)
      place(c, 108, 108, 100, 100)

      drag(c, [180, 150], [190, 150])
      // Onto the right half of c, which comes before it.
      drag(a, [150, 50], [190, 150])
      yield* tick

      assert.deepStrictEqual(ends, [
        { _tag: "Cancelled", id: "c" },
        { _tag: "Dropped", id: "a", from: { list: "tiles", index: 0 }, to: { list: "tiles", index: 1 } }
      ])
    }))

  it.effect("horizontal trackDrag follows a grid resized during the drag, and drops onto a tile spanning lines", () =>
    Effect.gen(function*() {
      const { ends, list, place, tiles } = yield* tileList(Array.from({ length: 5 }, (_, i) => `tile-${i}`))
      // Three columns after 20px of padding, where tile 0 spans both lines:
      // 0 1 2
      // 0 3 4
      const lay = (width: number) => {
        place(list, 0, 0, 20 + 3 * width, 200)
        place(tiles[0], 20, 0, width, 200)
        tiles.slice(1).forEach((tile, i) => place(tile, 20 + width * (1 + i % 2), 100 * Math.floor(i / 2), width, 100))
      }
      lay(200)

      // Into the padding before tile 0, once the columns are half as wide.
      pointer(tiles[1], "pointerdown", 300, 50, "mouse")
      pointer(tiles[1], "pointermove", 310, 50, "mouse")
      lay(100)
      pointer(tiles[1], "pointermove", 10, 50, "mouse")
      pointer(tiles[1], "pointerup", 10, 50, "mouse")

      // Onto the lower left of tile 0, beside the second line.
      drag(tiles[4], [270, 150], [40, 150])
      yield* tick

      assert.deepStrictEqual(ends, [
        { _tag: "Dropped", id: "tile-1", from: { list: "tiles", index: 1 }, to: { list: "tiles", index: 0 } },
        { _tag: "Dropped", id: "tile-4", from: { list: "tiles", index: 4 }, to: { list: "tiles", index: 0 } }
      ])
    }))

  it.effect("a horizontal drag scrolls sideways, and vertically only when the list wraps", () =>
    Effect.gen(function*() {
      const { app: scroller, list, place, tiles } = yield* tileList(Array.from({ length: 6 }, (_, i) => `col-${i}`))
      scroller.style.overflowX = "auto"
      scroller.style.overflowY = "auto"
      let scrollLeft = 0
      let scrollTop = 1000
      Object.defineProperties(scroller, {
        clientWidth: { value: 600 },
        scrollWidth: { value: 720 },
        clientHeight: { value: 400 },
        scrollHeight: { value: 3040 },
        scrollLeft: {
          get: () => scrollLeft,
          set: (value: number) => {
            scrollLeft = Math.min(120, Math.max(0, value))
          }
        },
        scrollTop: {
          get: () => scrollTop,
          set: (value: number) => {
            scrollTop = Math.min(2640, Math.max(0, value))
          }
        }
      })
      scroller.scrollBy = ((xOrOptions?: number | ScrollToOptions, y?: number) => {
        const dx = typeof xOrOptions === "number" ? xOrOptions : (xOrOptions?.left ?? 0)
        const dy = typeof xOrOptions === "number" ? (y ?? 0) : (xOrOptions?.top ?? 0)
        scroller.scrollLeft = scrollLeft + dx
        scroller.scrollTop = scrollTop + dy
      }) as typeof scroller.scrollBy
      const frames: Array<FrameRequestCallback> = []
      const requestFrame = window.requestAnimationFrame
      window.requestAnimationFrame = (frame) => frames.push(frame)
      yield* Effect.addFinalizer(() => Effect.sync(() => (window.requestAnimationFrame = requestFrame)))

      // A sticky single-line row of 120x40px columns at the top of a 600x400px scroller.
      list.style.position = "sticky"
      list.style.top = "0px"
      list.style.display = "flex"
      place(scroller, 0, 0, 600, 400)
      place(list, 0, 0, 720, 40)
      tiles.forEach((tile, i) => place(tile, i * 120, 0, 120, 40))

      // Drag the first column a few pixels right near the top edge and hold.
      pointer(tiles[0], "pointerdown", 60, 20, "mouse")
      pointer(tiles[0], "pointermove", 70, 20, "mouse")
      frames.shift()?.(0)
      assert.strictEqual(scroller.scrollTop, 1000)
      assert.strictEqual(scroller.scrollLeft, 0)

      // Dragging near the right edge still scrolls sideways without scrolling vertically.
      pointer(tiles[0], "pointermove", 590, 20, "mouse")
      frames.shift()?.(0)
      assert.isTrue(scroller.scrollLeft > 0)
      assert.strictEqual(scroller.scrollTop, 1000)

      // Scrolling the container while dragging updates the dragged row offset.
      scroller.scrollLeft = 40
      scroller.dispatchEvent(new Event("scroll"))
      assert.strictEqual(tiles[0].style.getPropertyValue("--sortable-drag-x"), "570px")
      scroller.scrollLeft = 0
      scroller.dispatchEvent(new Event("scroll"))

      // With its last column wrapped onto a second line, the list scrolls up too.
      place(tiles[5], 0, 40, 120, 40)
      frames.shift()?.(0)
      assert.isTrue(scroller.scrollTop < 1000)

      pointer(tiles[0], "pointerup", 590, 20, "mouse")
    }))
})
