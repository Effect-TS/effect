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

// `?long` is a list of 20px items to scroll through, where item 93 can grow.
const long = search.has("long")
if (long) root.classList.add("long")
if (search.has("gap")) root.style.setProperty("--gap", search.get("gap") + "px")
const sticky = search.has("sticky")
  ? (search.get("sticky") || "0").split(",").map(Number)
  : undefined
const external = search.has("external")

const Message = UiSchema.TaggedEnum({ Turned: {} })

// Five 20px items fill the viewport, so the sixth's size is the scroll limit.
const Page = Html.component({
  name: "Page",
  props: Schema.Struct({}),
  model: Schema.Struct({ horizontal: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ horizontal: false }),
  update: { Turned: () => ({ horizontal: true }) },
  view: (h, { horizontal }) =>
    h.div.class(horizontal ? "horizontal" : "vertical").children([
      h.button.attrs({ id: "turn", hidden: "" }).on("click", Message.Turned()),
      VirtualList(h, {
        props: {
          count: long ? 100 : 6,
          itemSize: 20,
          followEnd: !long,
          horizontal,
          sticky,
          scrollContainer: external ? "nearest" : undefined
        },
        onEmit: () => undefined,
        view: (list) =>
          (external ? h.div.class("viewport") : list.viewport(h.div.class("viewport"))).children([
            list.list(h.ul.class("list")).children(
              list.items.map((index) =>
                list.item({
                  element: h.li.class(sticky?.includes(index) ? "item header" : "item").key(String(index)),
                  index
                }).children("Item " + index)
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
