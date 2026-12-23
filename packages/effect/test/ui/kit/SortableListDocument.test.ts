// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { type Component, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { SortableList } from "effect/ui/kit"
import { activate, byId, container, key, layout, pointer, press, tick } from "./utils/document.ts"

const Todo = Schema.Struct({ id: Schema.String, title: Schema.String })
type Todo = typeof Todo.Type

const reorder = <A>(
  items: ReadonlyArray<A>,
  from: number,
  to: number
): Array<A> => {
  const next = [...items]
  const [moved] = next.splice(from, 1)
  if (moved !== undefined) next.splice(to, 0, moved)
  return next
}

const announce = (
  announcement: Component.Headless.Parts<typeof SortableList>["announcement"],
  todos: ReadonlyArray<Todo>
): string => {
  if (announcement === undefined) return ""
  const title = todos.find((todo) => todo.id === announcement.id)?.title ??
    announcement.id
  return `${title} ${announcement._tag} ${announcement.position} of ${announcement.count}`
}

describe("SortableList in a document", { concurrent: false }, () => {
  it.effect("keyboard reorder with h.lazy rows emits once, avoids row re-renders during move, and keeps focus on the moved handle", () =>
    Effect.gen(function*() {
      let rowRenders = 0
      const TodoContent = (h: Html.H<any>, todo: Todo) => {
        rowRenders += 1
        return h.span.children(todo.title)
      }

      const Message = UiSchema.TaggedEnum({
        Reordered: { from: Schema.Number, to: Schema.Number },
        PressedEscape: {}
      })

      const App = Html.component({
        name: "SortableTodos",
        model: Schema.Struct({
          todos: Schema.Array(Todo),
          events: Schema.Array(
            Schema.Struct({ from: Schema.Number, to: Schema.Number })
          ),
          escapes: Schema.Number
        }),
        message: Message
      }).make({
        init: () => ({
          todos: [
            { id: "a", title: "Buy milk" },
            { id: "b", title: "Walk dog" },
            { id: "c", title: "Read book" }
          ],
          events: [],
          escapes: 0
        }),
        update: {
          Reordered: ($, { from, to }) =>
            $.evolve({
              todos: reorder($.model.todos, from, to),
              events: [...$.model.events, { from, to }]
            }),
          PressedEscape: ($) => $.evolve({ escapes: $.model.escapes + 1 })
        },
        view: (h, model) =>
          SortableList(h, {
            props: { items: model.todos.map((todo) => todo.id) },
            onEmit: {
              Reordered: ({ from, to }) => Message.Reordered({ from, to })
            },
            view: (sortableList) =>
              h.div.on(
                "keydown",
                ({ key }) => key === "Escape" ? Message.PressedEscape() : undefined
              ).children(
                sortableList.list(h.ul.attr("id", "list")).children(
                  model.todos.map((todo) =>
                    sortableList.item({
                      element: h.li.attr("data-id", todo.id),
                      id: todo.id
                    }).children(
                      sortableList.handle({
                        element: h.button.attr("id", `handle-${todo.id}`),
                        id: todo.id
                      }).attr("aria-label", `Reorder ${todo.title}`),
                      h.lazy(TodoContent, todo)
                    )
                  )
                ),
                sortableList.status(h.div.attr("id", "status")).children(
                  announce(sortableList.announcement, model.todos)
                )
              )
          })
      })

      const app = yield* container
      const root = yield* BrowserHost.mountEffect(App, {}, app)
      yield* tick
      const rendersAfterMount = rowRenders

      const handleA = byId("handle-a") as HTMLButtonElement
      handleA.focus()
      assert.strictEqual(document.activeElement?.id, "handle-a")

      activate(handleA)
      yield* tick
      key(handleA, "ArrowDown")
      key(handleA, "ArrowDown")
      yield* tick
      assert.strictEqual(rowRenders, rendersAfterMount)

      activate(handleA)
      yield* tick

      const order = Array.from(
        app.querySelectorAll("#list > li"),
        (li) => li.getAttribute("data-id")
      )
      assert.deepStrictEqual(order, ["b", "c", "a"])
      assert.deepStrictEqual(root.model()?.events, [{ from: 0, to: 2 }])
      assert.strictEqual(document.activeElement?.id, "handle-a")
      assert.strictEqual(
        byId("status").textContent,
        "Buy milk Dropped 3 of 3"
      )

      // An idle handle leaves Escape to the enclosing element; a move's
      // Escape cancels the move instead.
      key(handleA, "Escape")
      activate(handleA)
      yield* tick
      key(handleA, "Escape")
      yield* tick
      assert.strictEqual(root.model()?.escapes, 1)
      assert.strictEqual(
        byId("status").textContent,
        "Buy milk Cancelled 3 of 3"
      )
    }).pipe(Effect.scoped))

  it.effect("pick-then-place survives an iOS tap's focusout before click, cancels after an interrupted press, and pointer drags reorder within one list", () =>
    Effect.gen(function*() {
      const Message = UiSchema.TaggedEnum({
        ReorderedFirst: { from: Schema.Number, to: Schema.Number },
        ReorderedSecond: { from: Schema.Number, to: Schema.Number }
      })

      const DualLists = Html.component({
        name: "DualLists",
        model: Schema.Struct({
          first: Schema.Array(Schema.String),
          second: Schema.Array(Schema.String)
        }),
        message: Message
      }).make({
        init: () => ({
          first: ["a", "b", "c"],
          second: ["x", "y"]
        }),
        update: {
          ReorderedFirst: ($, { from, to }) => $.evolve({ first: reorder($.model.first, from, to) }),
          ReorderedSecond: ($, { from, to }) => $.evolve({ second: reorder($.model.second, from, to) })
        },
        view: (h, model) => {
          const renderList = (
            key: string,
            prefix: string,
            items: ReadonlyArray<string>,
            onReorder: (
              event: { readonly from: number; readonly to: number }
            ) => typeof Message.Type
          ) =>
            SortableList(h, {
              key,
              props: { items },
              onEmit: { Reordered: onReorder },
              view: (sortableList) =>
                sortableList.list(h.ul.attr("id", prefix)).children(
                  items.map((id) =>
                    sortableList.item({
                      element: h.li.attr("id", `${prefix}-${id}`),
                      id
                    }).children(
                      sortableList.handle({
                        element: h.button.attr("id", `${prefix}-handle-${id}`),
                        id
                      }).children(id)
                    )
                  )
                )
            })
          return h.div(
            renderList(
              "list",
              "first",
              model.first,
              (event) => Message.ReorderedFirst(event)
            ),
            renderList(
              "List",
              "second",
              model.second,
              (event) => Message.ReorderedSecond(event)
            )
          )
        }
      })

      const app = yield* container
      const root = yield* BrowserHost.mountEffect(DualLists, {}, app)
      yield* tick

      // iOS: a tap sends pointerdown, then a mousedown that blurs the
      // current handle without focusing the tapped one, then the click.
      const handleA = byId("first-handle-a") as HTMLButtonElement
      const handleC = byId("first-handle-c") as HTMLButtonElement
      handleA.focus()
      activate(handleA)
      yield* tick

      press(handleC, "touch")
      handleC.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true })
      )
      handleA.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: null })
      )
      handleC.dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          cancelable: true,
          detail: 1,
          pointerType: "touch"
        })
      )
      yield* tick
      assert.deepStrictEqual(root.model()?.first, ["b", "c", "a"])

      for (
        const interrupt of [
          () =>
            document.dispatchEvent(
              new PointerEvent("pointercancel", {
                bubbles: true,
                pointerType: "touch"
              })
            ),
          () => window.dispatchEvent(new Event("blur"))
        ]
      ) {
        handleA.focus()
        activate(handleA)
        yield* tick
        assert.strictEqual(handleA.getAttribute("aria-pressed"), "true")
        press(handleA, "touch")
        handleA.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, cancelable: true })
        )
        yield* tick
        interrupt()
        yield* tick
        handleA.dispatchEvent(
          new FocusEvent("focusout", { bubbles: true, relatedTarget: null })
        )
        yield* tick
        assert.strictEqual(handleA.getAttribute("aria-pressed"), "false")
      }

      // Rows are 40px tall; the second list sits below the first.
      const place = yield* layout
      const stack = (id: string, ids: ReadonlyArray<string>, top: number) => {
        place(byId(id), 100, top, 200, 40 * ids.length)
        ids.forEach((row, at) => place(byId(`${id}-${row}`), 100, top + 40 * at, 200, 40))
      }
      stack("first", ["b", "c", "a"], 200)
      stack("second", ["x", "y"], 400)

      // A finger on a handle drags once it moves. Touch pointer events stay
      // on the pressed handle, and the drop goes by row midpoints.
      assert.strictEqual(handleA.style.getPropertyValue("touch-action"), "none")
      const itemA = byId("first-a")
      pointer(handleA, "pointerdown", 150, 300)
      pointer(handleA, "pointermove", 150, 302)
      yield* tick
      assert.isFalse(itemA.hasAttribute("data-dragging"))
      pointer(handleA, "pointermove", 150, 230)
      yield* tick
      assert.isTrue(itemA.hasAttribute("data-dragging"))
      assert.strictEqual(byId("first-c").getAttribute("data-drop-position"), "before")
      // Touch captured the pressed handle. The row taking capture moves it
      // off the handle, and that loss bubbles through the row.
      handleA.dispatchEvent(
        new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1, pointerType: "touch" })
      )
      yield* tick
      assert.isTrue(itemA.hasAttribute("data-dragging"))
      pointer(handleA, "pointerup", 150, 230)
      // The click that ends the drag doesn't pick the row up.
      handleA.dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          cancelable: true,
          detail: 1,
          pointerType: "touch"
        })
      )
      yield* tick
      assert.deepStrictEqual(root.model()?.first, ["b", "a", "c"])
      assert.isFalse(itemA.hasAttribute("data-dragging"))
      assert.strictEqual(handleA.getAttribute("aria-pressed"), "false")

      // A mouse drags from the row body. Another list doesn't take the row.
      stack("first", ["b", "a", "c"], 200)
      const itemB = byId("first-b")
      const otherX = byId("second-x")
      pointer(itemB, "pointerdown", 250, 220, "mouse")
      pointer(otherX, "pointermove", 250, 420, "mouse")
      yield* tick
      assert.isTrue(itemB.hasAttribute("data-dragging"))
      pointer(otherX, "pointerup", 250, 420, "mouse")
      yield* tick
      assert.deepStrictEqual(root.model()?.first, ["b", "a", "c"])
      assert.deepStrictEqual(root.model()?.second, ["x", "y"])

      // A move with no button down means the document missed the release, so
      // the drag cancels rather than dropping where it last landed.
      pointer(itemB, "pointerdown", 250, 220, "mouse")
      pointer(itemB, "pointermove", 250, 310, "mouse")
      yield* tick
      assert.strictEqual(byId("first-c").getAttribute("data-drop-position"), "after")
      document.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          isPrimary: true,
          pointerId: 1,
          pointerType: "mouse",
          buttons: 0,
          clientX: 250,
          clientY: 310
        })
      )
      yield* tick
      assert.isFalse(itemB.hasAttribute("data-dragging"))
      assert.deepStrictEqual(root.model()?.first, ["b", "a", "c"])

      // Escape cancels, and the release that follows doesn't pick the row up.
      const handleB = byId("first-handle-b")
      pointer(handleB, "pointerdown", 150, 220)
      pointer(handleB, "pointermove", 150, 310)
      yield* tick
      assert.isTrue(itemB.hasAttribute("data-dragging"))
      handleB.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      )
      yield* tick
      assert.isFalse(itemB.hasAttribute("data-dragging"))
      pointer(handleB, "pointerup", 150, 310)
      handleB.dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          cancelable: true,
          detail: 1,
          pointerType: "touch"
        })
      )
      yield* tick
      assert.strictEqual(handleB.getAttribute("aria-pressed"), "false")
      assert.deepStrictEqual(root.model()?.first, ["b", "a", "c"])

      // A release where something else covers the list, such as a footer
      // below the list's scrolling column, cancels.
      const footer = document.body.appendChild(document.createElement("footer"))
      yield* Effect.addFinalizer(() => Effect.sync(() => footer.remove()))
      place(footer, 100, 300, 200, 60)
      pointer(itemB, "pointerdown", 250, 220, "mouse")
      pointer(footer, "pointermove", 250, 310, "mouse")
      yield* tick
      assert.isTrue(itemB.hasAttribute("data-dragging"))
      assert.isFalse(byId("first-c").hasAttribute("data-drop-position"))
      pointer(footer, "pointerup", 250, 310, "mouse")
      yield* tick
      assert.deepStrictEqual(root.model()?.first, ["b", "a", "c"])

      // A fresh press means the document missed the last release, so the
      // drag it started is over and the new press's release drops nothing.
      const itemC = byId("first-c")
      pointer(itemB, "pointerdown", 250, 220, "mouse")
      pointer(itemB, "pointermove", 250, 290, "mouse")
      yield* tick
      assert.strictEqual(byId("first-a").getAttribute("data-drop-position"), "after")
      pointer(itemC, "pointerdown", 250, 290, "mouse")
      pointer(itemC, "pointerup", 250, 290, "mouse")
      yield* tick
      assert.isFalse(itemB.hasAttribute("data-dragging"))
      assert.deepStrictEqual(root.model()?.first, ["b", "a", "c"])

      // The row captures the pointer, so its release arrives from outside the
      // document. Losing the capture cancels.
      pointer(itemB, "pointerdown", 250, 220, "mouse")
      pointer(itemB, "pointermove", 250, 290, "mouse")
      yield* tick
      itemB.dispatchEvent(new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1, pointerType: "mouse" }))
      yield* tick
      assert.isFalse(itemB.hasAttribute("data-dragging"))
      pointer(itemB, "pointerup", 250, 290, "mouse")
      yield* tick
      assert.deepStrictEqual(root.model()?.first, ["b", "a", "c"])
    }).pipe(Effect.scoped))

  it.effect("a horizontal SortableList on one line keeps a vertical scroller still at its top edge and still scrolls it sideways", () =>
    Effect.gen(function*() {
      const Message = UiSchema.TaggedEnum({
        Reordered: { from: Schema.Number, to: Schema.Number }
      })
      const HorizontalList = Html.component({
        name: "HorizontalList",
        model: Schema.Struct({ items: Schema.Array(Schema.String) }),
        message: Message
      }).make({
        init: () => ({ items: ["a", "b", "c", "d", "e"] }),
        update: {
          Reordered: ($, { from, to }) => $.evolve({ items: reorder($.model.items, from, to) })
        },
        view: (h, model) =>
          h.div.attr("id", "box").children(
            SortableList(h, {
              props: { items: model.items, orientation: "horizontal" },
              onEmit: { Reordered: ({ from, to }) => Message.Reordered({ from, to }) },
              view: (sortableList) =>
                sortableList.list(h.ul.attr("id", "list")).children(
                  model.items.map((id) =>
                    sortableList.item({ element: h.li.attr("id", id), id }).children(
                      sortableList.handle({ element: h.button.attr("id", `handle-${id}`), id }).children(id)
                    )
                  )
                )
            })
          )
      })

      const app = yield* container
      yield* BrowserHost.mountEffect(HorizontalList, {}, app)
      yield* tick
      const box = byId("box")
      box.style.overflowX = "auto"
      box.style.overflowY = "auto"
      let scrollLeft = 0
      let scrollTop = 1000
      Object.defineProperties(box, {
        clientWidth: { value: 600 },
        clientHeight: { value: 400 },
        scrollWidth: { value: 2000 },
        scrollHeight: { value: 3000 },
        scrollLeft: { get: () => scrollLeft },
        scrollTop: { get: () => scrollTop }
      })
      box.scrollBy = ((x: number, y: number) => {
        scrollLeft = Math.min(1400, Math.max(0, scrollLeft + x))
        scrollTop = Math.min(2600, Math.max(0, scrollTop + y))
      }) as typeof box.scrollBy
      const frames: Array<FrameRequestCallback> = []
      const requestFrame = window.requestAnimationFrame
      window.requestAnimationFrame = (frame) => frames.push(frame)
      yield* Effect.addFinalizer(() => Effect.sync(() => (window.requestAnimationFrame = requestFrame)))
      const place = yield* layout
      place(box, 100, 200, 600, 400)
      place(byId("list"), 100, 200, 600, 40)
      ;["a", "b", "c", "d", "e"].forEach((id, i) => place(byId(id), 100 + 120 * i, 200, 120, 40))

      pointer(byId("a"), "pointerdown", 160, 220, "mouse")
      pointer(byId("a"), "pointermove", 170, 220, "mouse")
      frames.shift()!(0)
      assert.strictEqual(scrollTop, 1000)
      assert.strictEqual(scrollLeft, 0)
      assert.strictEqual(frames.length, 0)

      pointer(byId("a"), "pointermove", 690, 220, "mouse")
      frames.shift()!(0)
      assert.strictEqual(scrollLeft, 16)
      assert.strictEqual(scrollTop, 1000)
      pointer(byId("a"), "pointerup", 690, 220, "mouse")
    }).pipe(Effect.scoped))
})
