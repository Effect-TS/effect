/**
 * @title Styling the kit once in app view functions
 *
 * Style kit components once in the app's own view functions and components.
 */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Dialog, DialogEvents, DialogProps, Field, Input, Switch } from "effect/ui/kit"

// These wrappers belong in the app's top-level `components/` folder, shared
// by every feature. Typing `h` as `Html.H<M>` lets any component's view
// call them with its own message type.

// `Switch` keeps no state, so it is a plain view function: no instance, no
// `key` and no `onEmit`. Its event is an `on<Event>` option that returns
// the caller's message.
export const SettingSwitch = <M>(h: Html.H<M>, options: {
  readonly label: string
  readonly checked: boolean
  readonly onToggle: (checked: boolean) => M
}) =>
  Switch(h, {
    props: { checked: options.checked },
    onToggle: ({ checked }) => options.onToggle(checked),
    view: (parts) =>
      // A `<label>` around the root names the switch.
      h.label.class("setting").children(
        parts.root(h.button.class("switch")).children(
          parts.thumb(h.span.class("switch-thumb"))
        ),
        options.label
      )
  })

// `Field` is a headless component: an instance tracks focus and touched
// state and generates the ids. Two calls under one parent each need a key,
// so the wrapper takes one. Use a stable name, never a list index.
export const TextField = <M>(h: Html.H<M>, options: {
  readonly key: string
  readonly label: string
  readonly value: string
  readonly error: string | null
  readonly onUpdate: (value: string) => M
}) =>
  Field(h, {
    key: options.key,
    props: { invalid: options.error !== null },
    view: (field) =>
      field.root(h.div.class("text-field")).children(
        field.label(h.label.class("text-field-label")).children(options.label),
        Input(h, {
          element: field.control(h.input.class("text-field-input")),
          props: { value: options.value },
          onUpdate: ({ value }) => options.onUpdate(value)
        }),
        field.error(h.p.class("text-field-error"))?.children(options.error)
      )
  })

// To keep the kit's call shape, define a headless component over the kit
// one and decorate its parts with `p.part(base, decorate)`. `AppDialog`
// takes and gives what `Dialog` does, so the caller writes its own markup
// and owns `open`, but every part already carries the app's classes. A
// caller's own classes are added to them, not replaced.
export const AppDialog = Html.component({
  name: "AppDialog",
  props: DialogProps,
  model: Schema.Null,
  // The Dialog's events come to this component's `update` as messages,
  // which emits them on unchanged.
  message: DialogEvents,
  events: DialogEvents
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  parts: (p) =>
    p.child(Dialog, {
      props: p.props,
      onEmit: (event) => event,
      parts: (dialog) => ({
        ...dialog,
        trigger: p.part(dialog.trigger, (b) => b.class("button")),
        // `backdrop` and `portal` return `undefined` while they're not
        // drawn, and so do the decorated parts.
        backdrop: p.part(dialog.backdrop, (b) => b.class("dialog-backdrop")),
        viewport: p.part(dialog.viewport, (b) => b.class("dialog-viewport")),
        popup: p.part(dialog.popup, (b) => b.class("dialog-popup")),
        title: p.part(dialog.title, (b) => b.class("dialog-title")),
        close: p.part(dialog.close, (b) => b.class("button"))
      })
    })
})

// The stylesheet that goes with them. State comes from the data attributes
// the parts write, so no class changes with the Model:
//
//   .switch[data-checked] { background: var(--accent) }
//   .switch-thumb { transition: translate 120ms }
//   .switch-thumb[data-checked] { translate: 1rem }
//   .text-field[data-focused] .text-field-label { color: var(--accent) }
//   .text-field[data-invalid] .text-field-input { border-color: var(--danger) }
//   .dialog-popup[data-starting-style], .dialog-popup[data-ending-style] { opacity: 0 }

export const NoteSettingsMessage = UiSchema.TaggedEnum({
  UpdatedTitleField: { title: Schema.String },
  UpdatedTagsField: { tags: Schema.String },
  ToggledPinnedSwitch: { pinned: Schema.Boolean },
  ToggledSharedSwitch: { shared: Schema.Boolean },
  RequestedHelpDialog: { open: Schema.Boolean }
})

// A feature component uses the wrappers and never repeats the markup.
export const NoteSettings = Html.component({
  name: "NoteSettings",
  model: Schema.Struct({
    title: Schema.String,
    tags: Schema.String,
    pinned: Schema.Boolean,
    shared: Schema.Boolean,
    help: Schema.Boolean
  }),
  message: NoteSettingsMessage
}).make({
  init: () => ({ title: "", tags: "", pinned: false, shared: false, help: false }),
  update: {
    UpdatedTitleField: ($, { title }) => $.evolve({ title }),
    UpdatedTagsField: ($, { tags }) => $.evolve({ tags }),
    ToggledPinnedSwitch: ($, { pinned }) => $.evolve({ pinned }),
    ToggledSharedSwitch: ($, { shared }) => $.evolve({ shared }),
    RequestedHelpDialog: ($, { open }) => $.evolve({ help: open })
  },
  view: (h, model) =>
    h.section(
      TextField(h, {
        key: "title",
        label: "Title",
        value: model.title,
        error: model.title.trim() === "" ? "A note needs a title" : null,
        onUpdate: (title) => NoteSettingsMessage.UpdatedTitleField({ title })
      }),
      TextField(h, {
        key: "tags",
        label: "Tags",
        value: model.tags,
        error: null,
        onUpdate: (tags) => NoteSettingsMessage.UpdatedTagsField({ tags })
      }),
      // View functions need no key, however many the view draws.
      SettingSwitch(h, {
        label: "Pinned",
        checked: model.pinned,
        onToggle: (pinned) => NoteSettingsMessage.ToggledPinnedSwitch({ pinned })
      }),
      SettingSwitch(h, {
        label: "Shared",
        checked: model.shared,
        onToggle: (shared) => NoteSettingsMessage.ToggledSharedSwitch({ shared })
      }),
      // Called like `Dialog`, with no classes to repeat.
      AppDialog(h, {
        props: { open: model.help },
        onEmit: {
          RequestedOpen: () => NoteSettingsMessage.RequestedHelpDialog({ open: true }),
          RequestedClose: () => NoteSettingsMessage.RequestedHelpDialog({ open: false }),
          Settled: () => undefined
        },
        view: (dialog) =>
          // A view draws one node, so the trigger and the portal share a
          // `display: contents` wrapper.
          h.div.style({ display: "contents" }).children(
            dialog.trigger(h.button).children("Help"),
            dialog.portal(h.div)?.children(
              dialog.backdrop(h.div),
              dialog.viewport(h.div).children(
                dialog.popup(h.div).children(
                  dialog.title(h.h2).children("Note settings"),
                  h.p("Pinned notes stay at the top of the list."),
                  dialog.close(h.button).children("Close")
                )
              )
            )
          )
      })
    )
})
