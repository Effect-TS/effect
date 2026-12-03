import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"

export const PermalinkMessage = UiSchema.TaggedEnum({
  ClickedCopy: {},
  FinishedCopy: { copied: Schema.Boolean },
  Cleared: {}
})

export const CopySectionLink = Command.make(
  "CopySectionLink",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.tryPromise(() =>
      navigator.clipboard.writeText(
        new URL(`#${id}`, document.baseURI).href
      )
    ).pipe(
      Effect.as(PermalinkMessage.FinishedCopy({ copied: true })),
      Effect.orElseSucceed(() =>
        PermalinkMessage.FinishedCopy({ copied: false })
      )
    )
)

export const ClearFeedback = Command.make(
  "ClearSectionLinkFeedback",
  {},
  () =>
    Effect.sleep("2 seconds").pipe(
      Effect.as(PermalinkMessage.Cleared())
    )
)

export const Permalink = Html.component({
  name: "Permalink",
  props: Schema.Struct({ id: Schema.String, label: Schema.String }),
  model: Schema.Literals(["Idle", "Copied", "Failed"]),
  message: PermalinkMessage
}).make({
  init: () => "Idle" as const,
  update: {
    ClickedCopy: ($) =>
      $.run(CopySectionLink.make({ id: $.props.id })),
    FinishedCopy: ($, { copied }) =>
      $.set(copied ? "Copied" : "Failed").run(ClearFeedback.make()),
    Cleared: () => "Idle" as const
  },
  view: (h, status) => {
    const label = `Copy link to ${h.props.label}`
    const feedback = status === "Copied"
      ? "Link copied"
      : status === "Failed"
      ? "Couldn't copy link"
      : ""
    return h.button
      .class(
        "mr-[0.35em] inline-flex size-[0.75em] flex-none translate-y-[0.06em]",
        "rounded-sm text-subtle-foreground hover:text-foreground",
        "focus-visible:text-foreground focus-visible:outline-accent",
        "motion-safe:transition-colors motion-safe:duration-150",
        "min-[64rem]:absolute min-[64rem]:top-[0.3em]",
        "min-[64rem]:right-full min-[64rem]:translate-y-0"
      )
      .attrs({
        type: "button",
        "aria-label": label,
        title: feedback || label
      })
      .on("click", PermalinkMessage.ClickedCopy())
      .children(
        Icon(h, status === "Copied" ? "check" : "link", {
          class: "size-full"
        }),
        h.span
          .class("sr-only")
          .attr("role", "status")
          .children(feedback)
      )
  }
})
