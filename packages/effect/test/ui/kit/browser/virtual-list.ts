import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { VirtualList } from "effect/ui/kit"

const search = new URLSearchParams(location.search)
const horizontal = search.has("horizontal")
const root = document.getElementById("root")!
root.classList.toggle("horizontal", horizontal)
if (search.has("rtl")) root.dir = "rtl"
// `?zoom` zooms an ancestor of the list, but not the page's body.
root.style.zoom = search.get("zoom") ?? ""
const target = search.has("dialog") ? root.appendChild(document.createElement("dialog")) : root
if (target instanceof HTMLDialogElement) target.showModal()

// Five 20px items fill the viewport, so the sixth's size is the scroll limit.
const Page = Html.component({
  name: "Page",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Ignored: {} })
}).make({
  init: () => ({}),
  update: { Ignored: ($) => $.model },
  view: (h) =>
    h.div(
      VirtualList(h, {
        props: { count: 6, itemSize: 20, followEnd: true, ...(horizontal ? { horizontal } : {}) },
        onEmit: () => undefined,
        view: (list) =>
          list.viewport(h.div.class("viewport")).children(
            list.list(h.ul.class("list")).children(
              list.items.map((index) =>
                list.item({ element: h.li.class("item").key(String(index)), index }).children("Item " + index)
              )
            )
          )
      })
    )
})

BrowserHost.mount(Page, {}, target).pipe(
  Layer.launch,
  Effect.runFork
)
