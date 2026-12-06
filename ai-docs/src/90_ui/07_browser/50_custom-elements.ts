/**
 * @title Using web components from other libraries
 *
 * Use a third-party web component with typed properties and events via
 * `Html.customElement`, and let the Model decide its cancelable changes.
 */
import { assert } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"

// A binding describes an element another library defines, here
// vanilla-colorful's `<hex-color-picker>`. Define it once, at module level,
// like a Command. It doesn't register the element: the app's entry module
// imports the library (`import "vanilla-colorful/hex-color-picker.js"`), so
// a test, which has no DOM, can import the component without it.
//
// Use a binding when the element takes properties and sends events. For a
// library you call methods on, such as a map or an editor, use a mount.
export const ColorPicker = Html.customElement({
  tag: "hex-color-picker",
  // Each property gets a typed method, here `.color(value)`.
  properties: { color: Schema.String },
  events: { "color-changed": Schema.Struct({ value: Schema.String }) }
})

// A property whose name the builder already uses, such as Shoelace's
// `content`, `id` or `class`, gets no method of its own: set it with
// `.prop("content", text)`, which is typed the same way.
export const Tooltip = Html.customElement({
  tag: "sl-tooltip",
  properties: {
    content: Schema.String,
    placement: Schema.Literals(["top", "right", "bottom", "left"])
  }
})

// The event is a fact about what the user did, as for a click.
const NoteColorMessage = UiSchema.TaggedEnum({
  PickedColor: { color: Schema.String }
})

// `ColorPicker(h)` takes the view's `h`, which fixes the handler's message
// type, and returns an HTML element builder, so `.attr`, `.class` and the
// native events chain with the property methods.
export const NoteColor = Html.component({
  name: "NoteColor",
  model: Schema.Struct({ color: Schema.String }),
  message: NoteColorMessage
}).make({
  init: () => ({ color: "#fde68a" }),
  update: {
    PickedColor: ($, { color }) => $.evolve({ color: () => color })
  },
  view: (h, model) =>
    h.section(
      Tooltip(h)
        .prop("content", "The note's card color")
        .placement("top")
        .children(
          // The view passes the Model's color on every render, but the host
          // writes the property only when it changes, so a drag in the
          // picker isn't interrupted.
          ColorPicker(h)
            .attr("aria-label", "Note color")
            .color(model.color)
            .on("color-changed", ({ value }) => NoteColorMessage.PickedColor({ color: value }))
        ),
      h.output(model.color)
    )
})

// The server renders the tags and attributes but never the properties.
// Hydration adopts the server's elements and sets the properties on them,
// keeping what the library already added if it loaded first.

// `fireElement` takes the binding, so the event name and `detail` are
// checked against its Schemas, and the handler gets `detail` decoded, as in
// the browser. `HtmlPlay` has the same step for whole-app tests.
export const picked = Effect.gen(function*() {
  const s = yield* HtmlScene.make(NoteColor, {})
  s.fireElement(
    ColorPicker,
    Locator.tag("hex-color-picker"),
    "color-changed",
    { value: "#bfdbfe" }
  )
    .expect(Locator.tag("output"))
    .toHaveText("#bfdbfe")
})

// Some widgets send a cancelable event before they change their own state,
// such as a toggle's `pressed-change`. `{ preventDefault: "always" }`
// cancels it before the handler runs, so the widget never commits on its
// own: `update` accepts or declines, and the host writes `pressed` when the
// Model changes it. The Model is the only writer.
export const Toggle = Html.customElement({
  tag: "x-toggle",
  properties: { pressed: Schema.Boolean },
  events: { "pressed-change": Schema.Struct({ value: Schema.Boolean }) }
})

const PinnedNotesMessage = UiSchema.TaggedEnum({
  AskedToPin: { title: Schema.String, pinned: Schema.Boolean },
  UnpinnedAll: {}
})

const titles = ["Groceries", "Rent", "Trip"]

export const PinnedNotes = Html.component({
  name: "PinnedNotes",
  model: Schema.Struct({
    pinned: Schema.Array(Schema.String),
    notice: Schema.String
  }),
  message: PinnedNotesMessage
}).make({
  init: () => ({ pinned: [], notice: "" }),
  update: {
    AskedToPin: ($, { pinned, title }) => {
      // The widget shows a change only once the host writes it back, so two
      // quick presses both ask to pin: drop the title first so asking twice
      // pins it once.
      const others = $.model.pinned.filter((t) => t !== title)
      if (!pinned) return { pinned: others, notice: "" }
      // Declining leaves `pinned` as it was, so the toggle stays off, and
      // the notice says why instead of a control that just won't move.
      if (others.length >= 2) return { ...$.model, notice: "Unpin a note to pin another" }
      return { pinned: [...others, title], notice: "" }
    },
    // A reset from outside the widget is an ordinary Model change: the host
    // writes `pressed` on every toggle whose value changed.
    UnpinnedAll: () => ({ pinned: [], notice: "" })
  },
  view: (h, model) =>
    h.section(
      h.ul(titles.map((title) =>
        h.li.key(title).children(
          Toggle(h)
            .pressed(model.pinned.includes(title))
            .on(
              "pressed-change",
              ({ value }) => PinnedNotesMessage.AskedToPin({ title, pinned: value }),
              { preventDefault: "always" }
            )
            .children(title)
        )
      )),
      h.button.on("click", PinnedNotesMessage.UnpinnedAll()).children("Unpin all"),
      h.output(model.notice)
    )
})

// Cancel every event, not only the ones `update` will decline: if the
// widget commits and `update` declines, the view renders the same `pressed`,
// so the host writes nothing and the two drift apart. Unlike `true`,
// `"always"` cancels even when the handler sends nothing. The cost is that
// the widget shows a change one render later.
//
// This suits value state, such as `pressed` or `checked`. Don't use it for
// `open` on a menu or a dialog: opened later by a property write, it misses
// the focus handling the widget does when the user opens it.

const pin = (title: string) => Locator.text(title, { exact: true })

export const vetoed = Effect.gen(function*() {
  const s = yield* HtmlScene.make(PinnedNotes, {})
  s.fireElement(Toggle, pin("Groceries"), "pressed-change", { value: true })
    .fireElement(Toggle, pin("Groceries"), "pressed-change", { value: true })
    .fireElement(Toggle, pin("Rent"), "pressed-change", { value: true })
    .fireElement(Toggle, pin("Trip"), "pressed-change", { value: true })
    // Cancelled though `update` declined it, so the widget stays off.
    .expectDefaultPrevented()
    .expect(Locator.tag("output"))
    .toHaveText("Unpin a note to pin another")
  assert.isFalse(s.get(pin("Trip")).props?.pressed)
  assert.isTrue(s.get(pin("Rent")).props?.pressed)
  s.click("Unpin all")
  assert.isFalse(s.get(pin("Rent")).props?.pressed)
})
