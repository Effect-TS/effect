import type { Html, Markdown } from "effect/ui/html"

const drawing = {
  fill: "none",
  stroke: "currentColor",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
  "aria-hidden": "true"
} satisfies Html.Attributes

/**
 * An arrow from the article to the fixed DevTools button.
 * styles.css moves its tail as the page scrolls, stretching the arrow.
 */
export const LauncherPointer = <M>(
  h: Html.H<M>,
  content: Markdown.InlineContent<M>
) =>
  h.div
    .class("launcher-section mx-auto mt-[1.1em] max-w-(--column)")
    .children(
      // Where the tail is on the page. It has no height.
      h.div
        .class("launcher-tail")
        .children(
          h.div
            .class("launcher-pointer")
            .children(
              h.div
                .class("launcher-pointer-ink")
                .children(
                  // Stretch the line but keep its end vertical so it meets
                  // the fixed-size arrowhead.
                  h.svg
                    .attrs({
                      ...drawing,
                      class: "launcher-pointer-line",
                      viewBox: "0 0 100 100",
                      preserveAspectRatio: "none"
                    })
                    .children(
                      h.path.attr(
                        "d",
                        "M 0 0 C 58 0, 100 38, 100 100"
                      )
                    ),
                  h.svg
                    .attrs({
                      ...drawing,
                      class: "launcher-pointer-head",
                      viewBox: "0 0 26 15"
                    })
                    .children(
                      h.path.attr("d", "M 1 1 L 13 15 L 25 1")
                    )
                )
            )
        ),
      content
    )
