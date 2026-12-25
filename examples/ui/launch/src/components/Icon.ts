import { type IconName, icons } from "#domain/icons/Icons"
import type { Html } from "effect/ui/html"

/**
 * A decorative Lucide icon in the text colour. It is a line drawing
 * unless `filled`, and 1rem square unless `class` sets its size.
 */
export const Icon = <M>(
  h: Html.H<M>,
  name: IconName,
  options: {
    readonly class?: string | undefined
    readonly filled?: boolean | undefined
  } = {}
) =>
  h.svg
    .class("flex-none", options.class ?? "size-4")
    .attrs({
      viewBox: "0 0 24 24",
      fill: options.filled === true ? "currentColor" : "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(
      icons[name].map(([tag, attrs], index) =>
        h.el(tag)
          .key(String(index))
          .attrs(
            Object.fromEntries(
              Object.entries(attrs).map(([key, value]) => [
                key,
                String(value)
              ])
            )
          )
      )
    )
