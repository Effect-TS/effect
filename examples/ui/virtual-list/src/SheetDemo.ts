import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { VirtualGrid, VirtualListScrollTarget } from "effect/ui/kit"

const SheetMessage = UiSchema.TaggedEnum({
  ToggledDirection: {},
  ClickedJump: {}
})

const columnName = (index: number): string =>
  index < 26
    ? String.fromCharCode(65 + index)
    : columnName(Math.floor(index / 26) - 1) +
      String.fromCharCode(65 + (index % 26))

export const SheetDemo = Html.component({
  name: "SheetDemo",
  model: Schema.Struct({ rtl: Schema.Boolean, jump: Schema.Number }),
  message: SheetMessage
}).make({
  init: () => ({ rtl: false, jump: 0 }),
  update: {
    ToggledDirection: ($) => ({ ...$.model, rtl: !$.model.rtl }),
    ClickedJump: ($) => ({ ...$.model, jump: $.model.jump + 1 })
  },
  view: (h, model) => {
    const jump = (index: number) =>
      model.jump === 0 ? undefined : {
        target: VirtualListScrollTarget.Index({ index }),
        align: "center" as const,
        id: model.jump
      }
    return h.div
      .class("page")
      .attr("dir", model.rtl ? "rtl" : "ltr")
      .children(
        h.div
          .class("toolbar")
          .children(
            h.button
              .attr("id", "direction")
              .on("click", SheetMessage.ToggledDirection())
              .children(model.rtl ? "Left to right" : "Right to left"),
            h.button
              .attr("id", "jump")
              .on("click", SheetMessage.ClickedJump())
              .children("Jump to row 5,000, column 100")
          ),
        VirtualGrid(h, {
          props: {
            rows: {
              count: 10_000,
              size: 32,
              firstPosition: 2,
              scrollTo: jump(4999)
            },
            columns: { count: 200, size: 96, overscan: 1, scrollTo: jump(99) }
          },
          view: (grid) =>
            grid.viewport(h.div.class("scroller")).children(
              grid.grid(h.div.class("sheet")).children(
                h.div
                  .class("sheet-header")
                  .attr("role", "row")
                  .attr("aria-rowindex", "1")
                  .children(
                    grid.columns.map((column) =>
                      grid.cell({
                        element: h.div
                          .class("sheet-cell")
                          .key(String(column))
                          .attr("role", "columnheader"),
                        index: column
                      }).children(columnName(column))
                    )
                  ),
                grid.body(h.div).children(
                  grid.rows.map((row) =>
                    grid.row({
                      element: h.div
                        .class("sheet-row")
                        .key(String(row)),
                      index: row
                    }).children(
                      grid.columns.map((column) =>
                        grid.cell({
                          element: h.div
                            .class("sheet-cell")
                            .key(String(column)),
                          index: column
                        }).children(
                          h.button
                            .class("row-button")
                            .children(columnName(column) + (row + 1))
                        )
                      )
                    )
                  )
                )
              )
            )
        })
      )
  }
})
