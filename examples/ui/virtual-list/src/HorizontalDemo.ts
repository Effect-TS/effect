import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { VirtualList } from "effect/ui/kit"
import { textOf } from "./shared.ts"

const HorizontalMessage = UiSchema.TaggedEnum({ ToggledDirection: {} })

export const HorizontalDemo = Html.component({
  name: "HorizontalDemo",
  model: Schema.Struct({ rtl: Schema.Boolean }),
  message: HorizontalMessage
}).make({
  init: () => ({ rtl: false }),
  update: { ToggledDirection: ($) => ({ rtl: !$.model.rtl }) },
  view: (h, model) =>
    h.div
      .class("page")
      .attr("dir", model.rtl ? "rtl" : "ltr")
      .children(
        h.div
          .class("toolbar")
          .children(
            h.button
              .attr("id", "direction")
              .on("click", HorizontalMessage.ToggledDirection())
              .children(model.rtl ? "Left to right" : "Right to left")
          ),
        VirtualList(h, {
          props: { count: 5_000, itemSize: 160, horizontal: true },
          view: (virtualList) =>
            virtualList.viewport(h.div.class("scroller sideways")).children(
              virtualList.list(h.ul.class("strip")).children(
                virtualList.items.map((index) =>
                  virtualList.item({
                    element: h.li
                      .class("chip")
                      .key(String(index)),
                    index
                  }).children(
                    h.strong.children("Card " + index),
                    h.p.children(textOf(index).slice(0, 20 + (index % 5) * 20))
                  )
                )
              )
            )
        })
      )
})
