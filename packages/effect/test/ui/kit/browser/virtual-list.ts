import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { VirtualList, type VirtualListEvents } from "effect/ui/kit"

declare global {
  var scrolls: Array<VirtualListEvents>
}

globalThis.scrolls = []

const Page = Html.component({
  name: "Page",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    VirtualList(h, {
      props: {
        count: 8,
        itemSize: 120,
        contentAlignment: "end",
        followEnd: { threshold: 48, behavior: "smooth" }
      },
      onEmit: (event) => {
        globalThis.scrolls.push(event)
      },
      view: (v) =>
        v.viewport(h.div.attr("id", "viewport")).children(
          v.list(h.div).children(
            v.items.map((index) => v.item({ element: h.div.key(String(index)), index }).children("Row " + index))
          )
        )
    })
})

BrowserHost.mount(Page, {}, document.getElementById("root")!).pipe(Layer.launch, Effect.runFork)
