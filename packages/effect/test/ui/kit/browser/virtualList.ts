import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { VirtualList } from "effect/ui/kit"

const count = 50
const Message = UiSchema.TaggedEnum({ Grew: {} })

const Page = Html.component({
  name: "Page",
  model: Schema.Struct({ grown: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ grown: false }),
  update: { Grew: () => ({ grown: true }) },
  view: (h, model) =>
    h.div.children(
      h.button.attr("id", "grow").on("click", Message.Grew()).children("Grow"),
      VirtualList(h, {
        props: { count, itemSize: 40, followEnd: { behavior: "smooth" } },
        view: (list) =>
          // A chat column: the list and a footer in a wrapper. The footer is
          // what Chromium's scroll anchoring holds in place.
          list.viewport(h.div.class("viewport")).children(
            h.div.children(
              list.list(h.ol.class("list")).children(
                list.items.map((index) =>
                  list.item({
                    element: h.li.key(String(index)).attr(
                      "style",
                      "height:" + (model.grown && index === count - 1 ? 140 : 40) + "px"
                    ),
                    index
                  }).children("Row " + index)
                )
              ),
              h.div.children("Footer")
            )
          )
      })
    )
})

BrowserHost.mount(Page, {}, document.getElementById("root")!).pipe(
  Layer.launch,
  Effect.runFork
)
