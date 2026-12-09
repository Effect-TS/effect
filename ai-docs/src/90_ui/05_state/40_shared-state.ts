/**
 * @title Sharing state with descendants
 *
 * Share a provider's state with its descendants with `shares`, `reads` and
 * `$.send`.
 */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

const TooltipProviderMessage = UiSchema.TaggedEnum({
  FocusedTooltip: { id: Schema.String },
  BlurredTooltip: { id: Schema.String }
})

// The provider: a headless component with `shares`. The state is its ordinary
// Model, so every change is logged and replayable. `value` picks what readers
// see. Keep it small: every reader re-renders when it changes.
export const TooltipProvider = Html.component({
  name: "TooltipProvider",
  model: Schema.Struct({ open: Schema.NullOr(Schema.String) }),
  message: TooltipProviderMessage,
  shares: {
    value: ({ model }) => ({ open: model.open }),
    // The messages readers may send with `$.send(TooltipProvider, ...)`.
    // They are facts, named like any other message.
    receives: ["FocusedTooltip", "BlurredTooltip"]
  },
  // After Back, start from `init` rather than reopen a tooltip nobody is
  // focused on.
  restore: false
}).make({
  init: () => ({ open: null }),
  update: ($, message) =>
    TooltipProviderMessage.match(message, {
      FocusedTooltip: ({ id }) => ({ open: id }),
      BlurredTooltip: ({ id }) => $.model.open === id ? { open: null } : $.model
    })
  // A provider with no parts of its own leaves `parts` out, and its `view`
  // closure receives `{}`.
})

const TooltipMessage = UiSchema.TaggedEnum({
  FocusedTooltip: { id: Schema.String },
  BlurredTooltip: { id: Schema.String }
})

// A reader. `h.reads.tooltips` in `view` and `$.reads.tooltips` in `update`
// are the nearest TooltipProvider's value. Read it there rather than copy it
// into the Model. Reading or sending puts
// `Component.Shared<"TooltipProvider">` in the requirements: the reader
// compiles anywhere, and a tree with no provider above it fails to type-check
// where its mount is run. Give providers distinct names, since the name is the
// type-level key.
export const Tooltip = Html.component({
  name: "Tooltip",
  props: Schema.Struct({ label: Schema.String, tip: Schema.String }),
  model: Schema.Null,
  message: TooltipMessage,
  reads: { tooltips: TooltipProvider }
}).make({
  init: () => null,
  // A blur of a tooltip that isn't open would change nothing, so skip the
  // send. `$.reads` is the value as this `update` runs: after a send it still
  // holds the old value until the provider's `update` has run.
  update: ($, message) =>
    message._tag === "BlurredTooltip" && $.reads.tooltips.open !== message.id
      ? $.model
      : $.send(TooltipProvider, message),
  view: (h) => {
    const id = h.id("tip")
    return h.span(
      h.button
        .attr("aria-describedby", id)
        .on("focus", TooltipMessage.FocusedTooltip({ id }))
        .on("blur", TooltipMessage.BlurredTooltip({ id }))
        .children(h.props.label),
      h.reads.tooltips.open === id &&
        h.span.id(id).attr("role", "tooltip").children(h.props.tip)
    )
  }
})

// The tree: readers go in the provider's closure, at any depth, which removes
// the requirement, so `FormatToolbar` requires nothing.
//
// Every provider update re-runs the closure, and a headless child in it
// re-renders each time. Put normal components directly under a provider, as
// here, or one normal component that holds the rest.
export const FormatToolbar = Html.component({
  name: "FormatToolbar",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    TooltipProvider(h, {
      view: () =>
        h.div.attr("role", "toolbar").children(
          Tooltip(h, { key: "bold", props: { label: "B", tip: "Bold (Ctrl+B)" } }),
          Tooltip(h, {
            key: "italic",
            props: { label: "I", tip: "Italic (Ctrl+I)" }
          })
        )
    })
})

// A reader outside the closure keeps the requirement, and so does every
// component that renders it, up to the root. Mounting that root compiles. The
// error is where the mount is run, and it reads like a missing service:
//
//   BrowserHost.mount(Tooltip, { label: "B", tip: "Bold" }, container).pipe(
//     Layer.launch,
//     // Type 'Shared<"TooltipProvider">' is not assignable to type 'never'.
//     Effect.runFork
//   )
//
// No Layer supplies it. Find the provider or shared key whose `name` matches
// the error, and follow references to either in required `reads` entries and
// `$.send` calls. A provider read with `optional: true` needs none above.
// Here the root is the reader. In a large tree, walk down from the root with
// `Component.Requirements<typeof Root>`: only the components on the path to
// such a reader have the requirement. Then render the provider around the
// reader, as `FormatToolbar` does, or host it on the root. In an `it.effect`
// test the same error is on the test body, as `Shared<"TooltipProvider">` not
// being assignable to `Scope`.
//
// In a `Scene` of `Tooltip` no provider is mounted: `s.shared(TooltipProvider,
// value)` gives the reader a value, and `s.sent(TooltipProvider, message)`
// acknowledges each send.
//
// For app-wide state, host the provider on the root by listing it in
// `Component.provide` (see "App-wide state with Component.provide").
