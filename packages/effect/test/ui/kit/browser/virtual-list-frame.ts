import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { VirtualList } from "effect/ui/kit"

const query = new URLSearchParams(location.search)
const mode = query.get("mode") ?? "viewport"
const horizontal = mode === "horizontal" || mode === "rtl"
const App = Html.component({ name: "Frame", model: Schema.Null, message: Schema.Never }).make({
  init: () => null,
  update: {},
  view: (h) => {
    const list = VirtualList(h, {
      props: {
        count: 10_000,
        itemSize: 32,
        overscan: 12,
        horizontal,
        measure: query.get("measure") !== "false",
        ...(mode === "external" ? { scrollContainer: { selector: ".external" } } : {})
      },
      view: (parts) => {
        const content = parts.list(h.div.class("list")).children(
          parts.items.map((index) =>
            parts.item({ element: h.div.key(String(index)).class("row"), index }).children(`Row ${index}`)
          )
        )
        return mode === "viewport" || horizontal
          ? parts.viewport(
            h.div.class(horizontal ? "viewport horizontal" : "viewport").attrs(mode === "rtl" ? { dir: "rtl" } : {})
          ).children(content)
          : content
      }
    })
    return mode === "external" ? h.div.class("external").children(list) : list
  }
})
BrowserHost.mount(App, {}, document.getElementById("root")!).pipe(Layer.launch, Effect.runFork)
