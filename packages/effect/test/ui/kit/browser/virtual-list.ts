import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { VirtualList } from "effect/ui/kit"

const search = new URLSearchParams(location.search)
const root = document.getElementById("root")!
if (search.has("rtl")) root.dir = "rtl"
// `?contained` makes an RTL body the containing block of fixed elements.
if (search.has("contained")) {
  document.body.dir = "rtl"
  document.body.style.transform = "translateZ(0)"
}
// `?zoom` zooms an ancestor of the list, but not the page's body.
root.style.zoom = search.get("zoom") ?? ""
const target = search.has("dialog") ? root.appendChild(document.createElement("dialog")) : root
if (target instanceof HTMLDialogElement) target.showModal()

const Message = UiSchema.TaggedEnum({ Turned: {} })

// Five 20px items fill the viewport, so the sixth's size is the scroll limit.
const Page = Html.component({
  name: "Page",
  props: Schema.Struct({}),
  model: Schema.Struct({ horizontal: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ horizontal: search.has("horizontal") }),
  update: { Turned: () => ({ horizontal: true }) },
  view: (h, { horizontal }) =>
    h.div.class(horizontal ? "horizontal" : "vertical").children([
      h.button.attrs({ id: "turn", hidden: "" }).on("click", Message.Turned()),
      VirtualList(h, {
        props: { count: 6, itemSize: 20, followEnd: true, horizontal },
        onEmit: () => undefined,
        view: (list) =>
          list.viewport(h.div.class("viewport")).children([
            list.list(h.ul.class("list")).children(
              list.items.map((index) =>
                list.item({ element: h.li.class("item").key(String(index)), index }).children("Item " + index)
              )
            ),
            h.div.class("footer")
          ])
      })
    ])
})

BrowserHost.mount(Page, {}, target).pipe(
  Layer.launch,
  Effect.runFork
)
