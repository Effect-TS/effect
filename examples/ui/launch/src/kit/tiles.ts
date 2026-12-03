import { Icon } from "#components/Icon"
import { DateTime, Effect, Redacted, Schema, Stream } from "effect"
import {
  Component,
  Mount,
  Subscription,
  UiSchema,
  type View
} from "effect/ui"
import { Html } from "effect/ui/html"
import {
  Accordion,
  AccordionItem,
  Autocomplete,
  Avatar,
  Button,
  Calendar,
  Checkbox,
  CheckboxGroup,
  Collapsible,
  Combobox,
  ContextMenu,
  DateField,
  DatePicker,
  Dialog,
  DirectionProvider,
  Drawer,
  Field,
  Fieldset,
  FileDrop,
  Form,
  Input,
  Menu,
  Menubar,
  Meter,
  NavigationLinks,
  NavigationMenu,
  NumberField,
  OTPField,
  Popover,
  PreviewCard,
  Progress,
  RadioGroup,
  RangeCalendar,
  ScrollArea,
  Select,
  Separator,
  Slider,
  SortableGroup,
  SortableList,
  Switch,
  Tabs,
  TimeField,
  TimeOfDay,
  Toaster,
  ToasterRelay,
  ToastProvider,
  Toggle,
  ToggleGroup,
  Toolbar,
  Tooltip,
  VirtualGrid,
  VirtualList
} from "effect/ui/kit"
import type { Module } from "./components.ts"
import {
  floating,
  keyboardCover,
  listActive,
  listItems,
  stage,
  typeaheadItems,
  typeaheadKey,
  typeaheadMatch
} from "./geometry.ts"

// Kit previews play while `on` is true; data attributes drive their CSS.
// Popups use `topLayer: false` to stay inside their tiles without
// blocking the article. Dialogs leave focus alone; previews are inert.
//
// Modules without views use custom illustrations. See geometry.ts for
// Positioning, VirtualKeyboard, ListNavigation and Typeahead.
// AlertDialog also uses plain elements: its modal top layer would
// block the article.

type Picture = <M>(h: Html.H<M>, on: boolean) => View.Content<M>

const bar = <M>(h: Html.H<M>, width: number, accent = false) =>
  h.span
    .class(accent ? "kit-bar kit-bar-accent" : "kit-bar")
    .style({
      width: `${width}px`
    })

const lines = <M>(h: Html.H<M>, widths: ReadonlyArray<number>) =>
  widths.map((width) => bar(h, width))

const avatarPortrait = `data:image/svg+xml,${
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="9.5" r="3.75" fill="white" fill-opacity="0.92"/><path d="M4 24c.8-4.6 4-7.5 8-7.5s7.2 2.9 8 7.5Z" fill="white" fill-opacity="0.92"/></svg>`
  )
}`

const fruits = ["apple", "pear", "plum"]

const menuItems = ["cut", "copy", "paste"].map((value) => ({
  value,
  label: value
}))

const regions = ["us-east-1", "eu-west-1"].map((value) => ({
  value,
  label: value
}))

const packages = ["effect/ui", "effect/ui-kit"].map((
  value
) => ({
  value,
  label: value
}))

const nov2026 = DateTime.makeUnsafe("2026-11-01T00:00:00Z")
const nov10 = DateTime.makeUnsafe("2026-11-10T00:00:00Z")
const nov12 = DateTime.makeUnsafe("2026-11-12T00:00:00Z")
const nov19 = DateTime.makeUnsafe("2026-11-19T00:00:00Z")
const nov26 = DateTime.makeUnsafe("2026-11-26T00:00:00Z")

const sortableRows = [
  { id: "a", width: 34, accent: true },
  { id: "b", width: 42, accent: false },
  { id: "c", width: 28, accent: false }
] as const

type CalendarParts = Component.Headless.Parts<typeof Calendar>

const monthGrid = <M>(
  h: Html.H<M>,
  month: CalendarParts["months"][number],
  weeks = month.weeks
) =>
  month.grid(h.table.class("kit-calendar-grid")).children(
    h.tbody.children(
      weeks.map((week, row) =>
        h.tr
          .key(String(row))
          .children(
            week.map((date) =>
              month.cell({ element: h.td, date }).children(
                month.day({ element: h.button, date })
              )
            )
          )
      )
    )
  )

const calendarPicture = <M>(
  h: Html.H<M>,
  calendar: CalendarParts
) => {
  const [month] = calendar.months
  return calendar.root(h.div.class("kit-calendar")).children(
    h.div
      .class("kit-calendar-head")
      .children(
        month.heading(h.span).children(bar(h, 24)),
        h.span
          .class("kit-calendar-nav")
          .children(
            calendar.previous(h.button).children("‹"),
            calendar.next(h.button).children("›")
          )
      ),
    monthGrid(h, month)
  )
}

// Disable collision avoidance so popups near the viewport edge
// keep their intended position inside the tile.
const inTile = {
  topLayer: false,
  collisionAvoidance: {
    side: "none",
    align: "none",
    fallbackAxisSide: "none"
  }
} as const

// A dialog drawn in place that leaves focus alone and ignores presses
// outside it.
const quietDialog = {
  topLayer: false,
  initialFocus: false,
  finalFocus: false,
  disablePointerDismissal: true
} as const

// The pictures ignore what the components ask for: `on` alone decides.
const none = () => undefined

const prefersReducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")
    .matches ??
    false

// ScrollArea has no controlled scroll position. This mount scrolls
// its viewport; the kit's mount updates the thumb.
const ScrollTo = Mount.make(
  "ScrollTo",
  {
    args: { top: Schema.Number, left: Schema.optional(Schema.Number) }
  },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(
      changes,
      ({ left = 0, top }) =>
        Effect.sync(() =>
          node.scrollTo({
            top,
            left,
            behavior: prefersReducedMotion() ? "instant" : "smooth"
          })
        )
    ).pipe(Effect.as(Component.noop))
)

const ToastPosterMessage = UiSchema.TaggedEnum({
  ChangedOn: { on: Schema.Boolean }
})

// Prop changes do not dispatch Messages. A Subscription keyed on
// `on` tells the provider to open or close the toast.
const ToastPoster = Html.component({
  name: "ToastPoster",
  props: Schema.Struct({ on: Schema.Boolean }),
  model: Schema.Null,
  message: ToastPosterMessage
}).make({
  init: () => null,
  update: {
    ChangedOn: ($, { on }) =>
      $.send(
        ToastProvider,
        on
          ? {
            _tag: "RequestedAdd",
            toast: {
              id: "deployed",
              title: "Deployed",
              type: "success"
            }
          }
          : { _tag: "RequestedClose", id: "deployed" }
      )
  },
  subscriptions: ({ props }) => [
    Subscription.make(
      "on",
      props.on,
      (on) => Stream.make(ToastPosterMessage.ChangedOn({ on }))
    )
  ],
  view: (h) =>
    h.div
      .class("kit-stack")
      .children(lines(h, [44, 30]))
})

// The Toaster's toast comes from a service, not from below the provider:
// a Subscription keyed on `on` posts through the Toaster, and the relay
// passes the request to the provider.
const ToasterTile = Component.provide(
  Html.component({
    name: "ToasterTile",
    props: Schema.Struct({ on: Schema.Boolean }),
    model: Schema.Null,
    message: Schema.Never
  }).make({
    init: () => null,
    update: ($) => $.model,
    subscriptions: ({ props }) => [
      Subscription.make(
        "on",
        props.on,
        (on) =>
          Stream.fromEffect(Toaster.use((toaster) =>
            on
              ? toaster.add({
                id: "synced",
                title: "Synced",
                type: "success"
              })
              : toaster.close("synced")
          )).pipe(Stream.drain)
      )
    ],
    view: (h) =>
      ToastProvider(h, {
        props: { topLayer: false, timeout: 0 },
        view: (toastProvider) =>
          h.div
            .class("kit-overlay")
            .children(
              ToasterRelay(h, {}),
              h.div
                .class("kit-stack")
                .children(lines(h, [52, 36])),
              toastProvider.viewport(h.div.class("kit-toasts"))
                .children(
                  toastProvider.toasts.map((toast) =>
                    toastProvider.root({
                      element: h.div.class("kit-toast"),
                      toast
                    })
                      .children(h.i, h.span)
                  )
                )
            )
      })
  }),
  Toaster.layer
)

// A Record over every module, so a module added to the kit fails the
// build until it has a picture.
const pictures: Record<Module, Picture> = {
  Accordion: (h, on) =>
    Accordion(h, {
      key: "Accordion",
      props: { value: on ? ["first"] : [] },
      view: (accordion) =>
        accordion.root(h.div.class("kit-accordion")).children(
          ["first", "second"].map((value, index) =>
            AccordionItem(h, {
              key: value,
              props: { value, index },
              view: (item) =>
                item.root(h.div.class("kit-accordion-item")).children(
                  item.trigger(h.button).children(
                    bar(h, index === 0 ? 40 : 34, index === 0),
                    Icon(h, "chevron", {
                      class: "kit-chevron size-2"
                    })
                  ),
                  item.panel(h.div.class("kit-panel"))?.children(
                    h.div
                      .class("kit-panel-body")
                      .children(lines(h, [58, 42]))
                  )
                )
            })
          )
        )
    }),
  AlertDialog: (h) =>
    h.div
      .class("kit-overlay")
      .children(
        lines(h, [60, 44]),
        h.div.class("kit-backdrop"),
        h.div
          .class("kit-pop kit-dialog")
          .children(
            bar(h, 36),
            h.div
              .class("kit-actions")
              .children(
                h.span.class("kit-key"),
                h.span.class("kit-key kit-key-danger")
              )
          )
      ),
  Autocomplete: (h, on) =>
    Autocomplete(h, {
      key: "Autocomplete",
      props: {
        open: on,
        value: on ? "effect/ui" : "",
        items: packages,
        ...inTile,
        anchor: "kit-autocomplete-input",
        sideOffset: 3
      },
      onEmit: none,
      view: (autocomplete) =>
        h.div
          .class("kit-overlay kit-top")
          .children(
            h.div
              .class("kit-input kit-typing-wrap")
              .attr("id", "kit-autocomplete-input")
              .children(
                autocomplete.input(h.input.class("kit-typing"))
              ),
            autocomplete.positioner(h.div.class("kit-positioner"))
              .children(
                autocomplete.popup(h.div.class("kit-popup kit-list"))
                  .children(
                    autocomplete.list(h.div).children(
                      autocomplete.items.map(({ label, value }) =>
                        autocomplete.item({ element: h.div, value })
                          .children(
                            label
                          )
                      )
                    )
                  )
              )
          )
    }),
  Avatar: (h, on) =>
    Avatar(h, {
      key: "Avatar",
      props: { src: on ? avatarPortrait : undefined },
      view: (avatar) =>
        avatar.root(h.span.class("kit-avatar mx-auto")).children(
          avatar.image(
            h.img
              .class("kit-avatar-img")
              .attr("alt", "")
          ),
          avatar.fallback(h.span)?.children("MB")
        )
    }),
  Button: (h) =>
    Button(h, {})
      .class("kit-button kit-button-primary mx-auto")
      .children("Deploy"),
  Calendar: (h, on) =>
    Calendar(h, {
      key: "Calendar",
      props: {
        value: on ? nov26 : nov12,
        month: nov2026,
        today: nov26,
        locale: "en-US"
      },
      onEmit: none,
      view: (calendar) => calendarPicture(h, calendar)
    }),
  Checkbox: (h, on) =>
    Checkbox(h, {
      key: "Checkbox",
      props: { checked: on },
      view: (checkbox) =>
        checkbox.root(h.button.class("kit-checkbox mx-auto"))
          .children(
            checkbox.indicator(h.span.class("kit-tick"))?.children(
              Icon(h, "check", { class: "size-2.5 stroke-3" })
            )
          )
    }),
  CheckboxGroup: (h, on) =>
    CheckboxGroup(h, {
      key: "CheckboxGroup",
      props: { value: on ? fruits : [], allValues: fruits },
      view: (group) =>
        group.root(h.div.class("kit-row kit-checkbox-group"))
          .children(
            Checkbox(h, {
              key: "all",
              props: { parent: true },
              view: (checkbox) =>
                checkbox.root(h.button.class("kit-checkbox"))
                  .children(
                    checkbox.indicator(h.span.class("kit-tick"))
                      ?.children(
                        Icon(h, "check", {
                          class: "size-2.5 stroke-3"
                        })
                      )
                  )
            }),
            fruits.map((fruit) =>
              Checkbox(h, {
                key: fruit,
                props: { value: fruit },
                view: (checkbox) =>
                  checkbox.root(h.button.class("kit-checkbox"))
                    .children(
                      checkbox.indicator(h.span.class("kit-tick"))
                        ?.children(
                          Icon(h, "check", {
                            class: "size-2.5 stroke-3"
                          })
                        )
                    )
              })
            )
          )
    }),
  Collapsible: (h, on) =>
    Collapsible(h, {
      key: "Collapsible",
      props: { open: on },
      view: (collapsible) =>
        collapsible.root(h.div.class("kit-collapsible")).children(
          collapsible.trigger(h.button).children(
            bar(h, 50, true),
            Icon(h, "chevron", { class: "kit-chevron size-2" })
          ),
          collapsible.panel(h.div.class("kit-panel"))?.children(
            h.div
              .class("kit-panel-body")
              .children(lines(h, [64, 48]))
          )
        )
    }),
  Combobox: (h, on) =>
    Combobox(h, {
      key: "Combobox",
      props: {
        open: on,
        inputValue: "",
        value: on ? ["ui", "kit"] : ["ui"],
        multiple: true,
        items: [{ value: "ui", label: "ui" }, {
          value: "kit",
          label: "kit"
        }],
        ...inTile,
        // Against the chips, not the input after them.
        anchor: "kit-combobox-chips",
        align: "start",
        sideOffset: 3
      },
      onEmit: none,
      view: (combobox) =>
        h.div
          .class("kit-overlay kit-top")
          .children(
            combobox.chips(
              h.div
                .class("kit-input kit-combobox")
                .attr("id", "kit-combobox-chips")
            ).children(
              combobox.selectedItems.map(({ label, value }) =>
                combobox.chip({
                  element: h.div.class("kit-chip"),
                  value
                })
                  .children(label)
              ),
              combobox.input(h.input)
            ),
            combobox.positioner(h.div.class("kit-positioner"))
              .children(
                combobox.popup(h.div.class("kit-popup kit-list"))
                  .children(
                    combobox.list(h.div).children(
                      combobox.items.map(({ label, value }) =>
                        combobox.item({ element: h.div, value })
                          .children(
                            label,
                            combobox.itemIndicator({
                              element: h.span,
                              value
                            })
                              ?.children("✓")
                          )
                      )
                    )
                  )
              )
          )
    }),
  ContextMenu: (h, on) =>
    ContextMenu(h, {
      key: "ContextMenu",
      props: {
        open: on,
        items: menuItems,
        ...inTile,
        anchor: "kit-context-point"
      },
      onEmit: none,
      view: (contextMenu) =>
        contextMenu.trigger(
          h.div.class("kit-overlay kit-context-area")
        )
          .children(
            h.span
              .class("kit-pointer")
              .attr("id", "kit-context-point"),
            contextMenu.positioner(h.div.class("kit-positioner"))
              .children(
                contextMenu.popup(h.div.class("kit-popup kit-menu"))
                  .children(
                    menuItems.map(({ value }, index) =>
                      contextMenu.item({ element: h.div, value })
                        .children(
                          bar(h, [28, 22, 30][index]!)
                        )
                    )
                  )
              )
          )
    }),
  DateField: (h, on) =>
    DateField(h, {
      key: "DateField",
      props: {
        value: on ? nov26 : null,
        locale: "en-US"
      },
      onEmit: none,
      view: (dateField) =>
        h.div
          .class("kit-input kit-typing-wrap")
          .children(
            dateField.input(
              h.input
                .class("kit-typing")
                .attr("placeholder", dateField.pattern)
            )
          )
    }),
  DatePicker: (h, on) =>
    DatePicker(h, {
      key: "DatePicker",
      props: {
        open: on,
        value: nov26,
        month: nov2026,
        today: nov26,
        locale: "en-US",
        ...inTile,
        sideOffset: 3
      },
      onEmit: none,
      view: (datePicker) => {
        const [month] = datePicker.months
        return h.div
          .class("kit-overlay kit-top")
          .children(
            h.div
              .class("kit-input kit-datepicker-input")
              .children(
                datePicker.input(h.input),
                datePicker.trigger(h.button).children("▾")
              ),
            datePicker.positioner(
              h.div.class("kit-positioner kit-fade")
            ).children(
              datePicker.popup(
                h.div.class("kit-popup kit-calendar-popup")
              ).children(
                datePicker.root(h.div.class("kit-calendar")).children(
                  monthGrid(h, month, month.weeks.slice(0, 4))
                )
              )
            )
          )
      }
    }),
  Dialog: (h, on) =>
    Dialog(h, {
      key: "Dialog",
      props: { open: on, ...quietDialog },
      onEmit: none,
      view: (dialog) =>
        h.div
          .class("kit-overlay")
          .children(
            lines(h, [50, 64]),
            dialog.portal(h.div.class("kit-portal"))?.children(
              dialog.backdrop(h.div.class("kit-backdrop")),
              dialog.popup(h.div.class("kit-popup kit-dialog"))
                .children(
                  bar(h, 40, true),
                  bar(h, 30)
                )
            )
          )
    }),
  Drawer: (h, on) =>
    Drawer(h, {
      key: "Drawer",
      props: { open: on, ...quietDialog },
      onEmit: none,
      view: (drawer) =>
        h.div
          .class("kit-overlay")
          .children(
            lines(h, [56, 40]),
            drawer.portal(h.div.class("kit-portal"))?.children(
              drawer.viewport(h.div.class("kit-viewport")).children(
                drawer.popup(h.div.class("kit-sheet")).children(
                  bar(h, 34, true),
                  bar(h, 54),
                  bar(h, 40)
                )
              )
            )
          )
    }),
  Field: (h, on) =>
    Field(h, {
      key: "Field",
      props: { invalid: on },
      view: (field) =>
        field.root(h.div.class("kit-field")).children(
          field.label(h.label).children(bar(h, 26)),
          field.control(h.input.class("kit-input")),
          field.error(h.div.class("kit-error"))
        )
    }),
  Fieldset: (h, on) =>
    Fieldset(h, {
      key: "Fieldset",
      props: { disabled: on },
      view: (fieldset) =>
        fieldset.root(h.fieldset.class("kit-fieldset")).children(
          fieldset.legend(h.div).children(bar(h, 20)),
          h.input.class("kit-input"),
          bar(h, 40)
        )
    }),
  FileDrop: (h) =>
    FileDrop(h, {
      key: "FileDrop",
      props: { accept: ["image/*"], multiple: true },
      onEmit: none,
      view: (fileDrop) =>
        fileDrop.root(h.div.class("kit-file-drop")).children(
          h.span.class("kit-file-chip"),
          fileDrop.trigger(h.button.class("kit-file-trigger"))
            .children(bar(h, 24))
        )
    }),
  Form: (h, on) =>
    Form(h, {
      key: "Form",
      view: (form) =>
        form.root(h.form.class("kit-form")).children(
          ["name", "email"].map((name, index) =>
            Field(h, {
              key: `Form-${name}`,
              props: { invalid: on && index === 1 },
              view: (field) =>
                field.root(h.div).children(
                  field.control(h.input.class("kit-input"))
                )
            })
          )
        )
    }),
  Input: (h, on) =>
    h.div
      .class("kit-input kit-typing-wrap")
      .children(
        Input(h, { props: { value: on ? "Hello, kit" : "" } })
          .class("kit-typing")
      ),
  ListNavigation: (h, on) => {
    const active = listActive(on)
    return h.div
      .class("kit-list-nav")
      .children(
        h.div
          .class("kit-list-nav-rows")
          .children(
            listItems.map(({ disabled, id, width }) =>
              h.div
                .key(id)
                .class("kit-list-nav-row")
                .attrs({
                  "data-active": id === active ? "" : undefined,
                  "data-disabled": disabled ? "" : undefined
                })
                .children(bar(h, width, id === active))
            )
          ),
        h.span
          .class("kit-keycap")
          .children("↓")
      )
  },
  Menu: (h, on) =>
    Menu(h, {
      key: "Menu",
      props: {
        open: on,
        items: menuItems,
        ...inTile,
        align: "start",
        sideOffset: 3,
        finalFocus: false
      },
      onEmit: none,
      view: (menu) =>
        h.div
          .class("kit-overlay kit-top")
          .children(
            menu.trigger({
              element: h.button.class("kit-button self-start")
            })
              .children("Edit ▾"),
            menu.positioner(h.div.class("kit-positioner")).children(
              menu.popup(
                h.div.class("kit-popup kit-menu kit-dropdown")
              )
                .children(
                  menuItems.map(({ value }, index) =>
                    menu.item({ element: h.div, value }).children(
                      bar(h, [40, 30, 44][index]!, index === 1)
                    )
                  )
                )
            )
          )
    }),
  Menubar: (h, on) =>
    Menubar(h, {
      key: "Menubar",
      props: {},
      view: (menubar) =>
        menubar.root(h.div.class("kit-menubar")).children(
          ["file", "edit", "view"].map((name, index) =>
            Menu(h, {
              key: name,
              props: {
                open: on && index === 1,
                items: menuItems,
                ...inTile,
                align: "start",
                sideOffset: 3,
                finalFocus: false
              },
              onEmit: none,
              view: (menu) =>
                h.div.children(
                  menu.trigger({ element: h.button }).children(
                    bar(h, 22)
                  ),
                  menu.positioner(h.div.class("kit-positioner"))
                    .children(
                      menu.popup(h.div.class("kit-popup kit-menu"))
                        .children(
                          menuItems.map(({ value }, item) =>
                            menu.item({ element: h.div, value })
                              .children(
                                bar(h, [28, 20, 24][item]!)
                              )
                          )
                        )
                    )
                )
            })
          )
        )
    }),
  Meter: (h, on) =>
    Meter(h, {
      key: "Meter",
      props: { value: on ? 82 : 38 },
      view: (meter) =>
        meter.root(h.div.class("kit-meter")).children(
          meter.track(h.div.class("kit-track")).children(
            meter.indicator(h.div.class("kit-fill"))
          )
        )
    }),
  NavigationLinks: (h, on) =>
    NavigationLinks(h, {
      key: "NavigationLinks",
      view: (navigationLinks) =>
        navigationLinks.root(h.nav.class("kit-nav")).children(
          navigationLinks.list(h.ul).children(
            [0, 1, 2].map((index) =>
              navigationLinks.item(h.li.key(String(index))).children(
                navigationLinks.link({
                  element: h.a.attr("href", "#ui-kit"),
                  active: index === (on ? 2 : 0)
                }).children(bar(h, 20))
              )
            )
          )
        )
    }),
  NavigationMenu: (h, on) =>
    NavigationMenu(h, {
      key: "NavigationMenu",
      props: { value: on ? "0" : null, ...inTile, sideOffset: 4 },
      onEmit: none,
      view: (navigationMenu) =>
        h.div
          .class("kit-overlay kit-top")
          .children(
            navigationMenu.root(h.nav.class("kit-nav")).children(
              navigationMenu.list(h.ul).children(
                ["0", "1"].map((value) =>
                  navigationMenu.item(h.li.key(value)).children(
                    navigationMenu.trigger({
                      element: h.button,
                      value
                    })
                      .children(bar(h, 20))
                  )
                )
              ),
              navigationMenu.portal(h.div.class("kit-portal"))
                ?.children(
                  navigationMenu.positioner(
                    h.div.class("kit-positioner")
                  )
                    .children(
                      navigationMenu.popup(
                        h.div.class("kit-popup kit-preview")
                      )
                        .children(
                          navigationMenu.viewport(h.div).children(
                            h.span.class("kit-thumb"),
                            bar(h, 34)
                          )
                        )
                    )
                )
            )
          )
    }),
  NumberField: (h, on) =>
    NumberField(h, {
      key: "NumberField",
      props: { value: on ? 4 : 3 },
      view: (numberField) =>
        numberField.root(h.div.class("kit-number")).children(
          numberField.group(h.div.class("kit-input")).children(
            numberField.decrement({ element: h.button }).children(
              "−"
            ),
            numberField.input(h.input),
            numberField.increment({ element: h.button }).children("+")
          )
        )
    }),
  OTPField: (h, on) =>
    OTPField(h, {
      key: "OTPField",
      props: { value: Redacted.make(on ? "4192" : ""), length: 4 },
      view: (otpField) =>
        otpField.root(h.div.class("kit-otp")).children(
          Array.from(
            { length: otpField.length },
            (_, index) => otpField.input({ element: h.input, index })
          )
        )
    }),
  Popover: (h, on) =>
    Popover(h, {
      key: "Popover",
      props: {
        open: on,
        ...inTile,
        initialFocus: false,
        finalFocus: false,
        side: "top",
        sideOffset: 4
      },
      onEmit: none,
      view: (popover) =>
        h.div
          .class("kit-overlay kit-under")
          .children(
            popover.trigger({ element: h.button.class("kit-button") })
              .children("Share"),
            popover.portal(h.div.class("kit-portal"))?.children(
              popover.positioner(h.div.class("kit-positioner"))
                .children(
                  popover.popup(h.div.class("kit-popup kit-popover"))
                    .children(bar(h, 40))
                )
            )
          )
    }),
  PreviewCard: (h, on) =>
    PreviewCard(h, {
      key: "PreviewCard",
      props: {
        open: on,
        ...inTile,
        side: "top",
        align: "start",
        sideOffset: 4
      },
      onEmit: none,
      view: (previewCard) =>
        h.div
          .class("kit-overlay kit-under")
          .children(
            previewCard.trigger({
              element: h.a
                .class("kit-link")
                .attr("href", "#effect-ui-kit")
            }).children("effect.website"),
            previewCard.portal(h.div.class("kit-portal"))?.children(
              previewCard.positioner(h.div.class("kit-positioner"))
                .children(
                  previewCard.popup(
                    h.div.class("kit-popup kit-preview")
                  )
                    .children(h.span.class("kit-thumb"), bar(h, 34))
                )
            )
          )
    }),
  Progress: (h, on) =>
    Progress(h, {
      key: "Progress",
      props: { value: on ? 92 : 8 },
      view: (progress) =>
        progress.root(h.div.class("kit-meter kit-progress")).children(
          progress.track(h.div.class("kit-track")).children(
            progress.indicator(h.div.class("kit-fill"))
          )
        )
    }),
  RadioGroup: (h, on) =>
    RadioGroup(h, {
      key: "RadioGroup",
      props: {
        value: on ? "b" : "a",
        items: ["a", "b", "c"].map((value) => ({ value }))
      },
      view: (radioGroup) =>
        radioGroup.root(h.div.class("kit-row kit-radios")).children(
          ["a", "b", "c"].map((value) =>
            radioGroup.radio({
              element: h.button.class("kit-radio"),
              value
            })
              .children(
                radioGroup.indicator({ element: h.span, value })
              )
          )
        )
    }),
  RangeCalendar: (h, on) =>
    RangeCalendar(h, {
      key: "RangeCalendar",
      props: {
        value: on
          ? { start: nov10, end: nov19 }
          : { start: nov10, end: nov12 },
        month: nov2026,
        today: nov26,
        locale: "en-US"
      },
      onEmit: none,
      view: (calendar) => calendarPicture(h, calendar)
    }),
  ScrollArea: (h, on) =>
    ScrollArea(h, {
      key: "ScrollArea",
      view: (scrollArea) =>
        // The root writes its own `position: relative`, so a layer
        // around it holds it to the picture.
        h.div
          .class("kit-scroll")
          .children(
            scrollArea.root(h.div.class("kit-scroll-area")).children(
              scrollArea.viewport(h.div.class("kit-scroll-viewport"))
                .onMount(ScrollTo({ top: on ? 24 : 0 }))
                .children(
                  scrollArea.content(
                    h.div.class("kit-scroll-content")
                  )
                    .children(
                      lines(h, [60, 44, 56, 38, 60, 48, 52, 40, 58])
                    )
                ),
              scrollArea.scrollbar({
                element: h.div.class("kit-scrollbar"),
                thumb: h.div.class("kit-scroll-thumb")
              })
            )
          )
    }),
  Select: (h, on) =>
    Select(h, {
      key: "Select",
      props: {
        open: on,
        value: "eu-west-1",
        items: regions,
        ...inTile,
        sideOffset: 3,
        finalFocus: false
      },
      onEmit: none,
      view: (select) =>
        h.div
          .class("kit-overlay kit-top")
          .children(
            select.trigger(h.button.class("kit-input kit-select"))
              .children(
                select.value(h.span),
                select.icon(h.span).children("▾")
              ),
            select.positioner(h.div.class("kit-positioner")).children(
              select.popup(h.div.class("kit-popup kit-list"))
                .children(
                  regions.map(({ label, value }) =>
                    select.item({ element: h.div, value }).children(
                      select.itemText(h.div).children(label),
                      select.itemIndicator({ element: h.span, value })
                        ?.children("✓")
                    )
                  )
                )
            )
          )
    }),
  Separator: (h) =>
    h.div
      .class("kit-stack")
      .children(
        bar(h, 50),
        Separator(h, {}).class("kit-separator"),
        bar(h, 36)
      ),
  Slider: (h, on) =>
    Slider(h, {
      key: "Slider",
      props: { value: on ? 75 : 25 },
      view: (slider) =>
        slider.root(h.div.class("kit-slider")).children(
          slider.control(h.div).children(
            slider.track(h.div.class("kit-track")).children(
              slider.indicator(h.div.class("kit-fill")),
              slider.thumb({
                element: h.div.class("kit-thumb"),
                input: h.input
              })
            )
          )
        )
    }),
  SortableGroup: (h, on) => {
    const lists = [
      { id: "todo", items: on ? ["b"] : ["a", "b"] },
      { id: "done", items: on ? ["a", "c"] : ["c"] }
    ]
    return SortableGroup(h, {
      key: "SortableGroup",
      props: { lists },
      onEmit: none,
      view: (sortableGroup) =>
        sortableGroup.root(h.div.class("kit-sortable-group"))
          .children(
            lists.map(({ id, items }) =>
              sortableGroup.list({
                element: h.ul.class("kit-sortable"),
                id
              }).children(
                items.map((item) => {
                  const { accent, width } = sortableRows.find((row) =>
                    row.id === item
                  )!
                  return sortableGroup.item({
                    element: h.li.class("kit-sortable-item"),
                    id: item
                  }).children(
                    sortableGroup.handle({
                      element: h.button.class("kit-grip"),
                      id: item
                    }),
                    bar(h, width - 10, accent)
                  )
                })
              )
            ),
            sortableGroup.status(h.div.class("sr-only"))
          )
    })
  },
  SortableList: (h, on) => {
    const items = on ? ["b", "a", "c"] : ["a", "b", "c"]
    return SortableList(h, {
      key: "SortableList",
      props: { items },
      onEmit: none,
      // The rows keep their place in the DOM and slide to their slot in
      // `items`, so the swap animates instead of jumping.
      view: (sortableList) =>
        h.div
          .class("kit-sortable-wrap")
          .children(
            sortableList.list(h.ul.class("kit-sortable")).children(
              sortableRows.map(({ accent, id, width }, index) =>
                sortableList.item({
                  element: h.li
                    .class("kit-sortable-item")
                    .style({
                      transform: `translateY(calc(${
                        items.indexOf(id) - index
                      } * (100% + 0.25rem)))`
                    }),
                  id
                }).children(
                  sortableList.handle({
                    element: h.button.class("kit-grip"),
                    id
                  }),
                  bar(h, width, accent)
                )
              )
            ),
            sortableList.status(h.div.class("sr-only"))
          )
    })
  },
  Switch: (h, on) =>
    Switch(h, {
      props: { checked: on },
      view: (parts) =>
        parts.root(h.button.class("kit-switch")).children(
          parts.thumb(h.span)
        )
    }),
  Tabs: (h, on) =>
    Tabs(h, {
      key: "Tabs",
      props: {
        value: on ? "b" : "a",
        tabs: [{ value: "a" }, { value: "b" }, { value: "c" }]
      },
      view: (tabs) =>
        tabs.root(h.div.class("kit-tabs")).children(
          tabs.list(h.div).children(
            ["a", "b", "c"].map((value) =>
              tabs.tab({ element: h.button, value }).children(
                bar(h, 20)
              )
            ),
            tabs.indicator(h.span.class("kit-indicator"))
          )
        )
    }),
  TimeField: (h, on) =>
    TimeField(h, {
      key: "TimeField",
      props: {
        value: on ? TimeOfDay.make("14:30") : null,
        locale: "en-US"
      },
      onEmit: none,
      view: (timeField) =>
        h.div
          .class("kit-input kit-typing-wrap")
          .children(
            timeField.input(
              h.input
                .class("kit-typing")
                .attr("placeholder", timeField.pattern)
            )
          )
    }),
  Toast: (h, on) =>
    ToastProvider(h, {
      key: "Toast",
      props: { topLayer: false, timeout: 0 },
      view: (toastProvider) =>
        h.div
          .class("kit-overlay")
          .children(
            ToastPoster(h, { props: { on } }),
            toastProvider.viewport(h.div.class("kit-toasts"))
              .children(
                toastProvider.toasts.map((toast) =>
                  toastProvider.root({
                    element: h.div.class("kit-toast"),
                    toast
                  })
                    .children(h.i, h.span)
                )
              )
          )
    }),
  Toaster: (h, on) =>
    ToasterTile(h, { key: "Toaster", props: { on } }),
  Toggle: (h, on) =>
    h.div
      .class("kit-row mx-auto")
      .children(
        Toggle(h, { props: { pressed: on } })
          .class("kit-button kit-toggle")
          .children("B"),
        Toggle(h, { props: { pressed: on } })
          .class("kit-button kit-toggle kit-toggle-late")
          .children("I")
      ),
  ToggleGroup: (h, on) =>
    ToggleGroup(h, {
      key: "ToggleGroup",
      props: {
        value: [on ? "R" : "L"],
        items: ["L", "C", "R"].map((value) => ({ value }))
      },
      view: (toggleGroup) =>
        toggleGroup.root(h.div.class("kit-segments")).children(
          ["L", "C", "R"].map((value) =>
            toggleGroup.item({ element: h.button, value }).children(
              value
            )
          )
        )
    }),
  Toolbar: (h) =>
    Toolbar(h, {
      key: "Toolbar",
      props: {
        items: ["cut", "copy", "trash"].map((value) => ({ value }))
      },
      view: (toolbar) =>
        toolbar.root(h.div.class("kit-segments kit-toolbar"))
          .children(
            (["cut", "copy", "trash"] as const).map((value) =>
              toolbar.button({ element: h.button, value }).children(
                Icon(h, value, { class: "size-2.5" })
              )
            )
          )
    }),
  Tooltip: (h, on) =>
    Tooltip(h, {
      key: "Tooltip",
      props: { open: on, ...inTile, sideOffset: 4 },
      onEmit: none,
      view: (tooltip) =>
        h.div
          .class("kit-overlay kit-under")
          .children(
            tooltip.trigger(h.button.class("kit-button")).children(
              Icon(h, "copy", { class: "size-2.5" })
            ),
            tooltip.positioner(h.div.class("kit-positioner kit-fade"))
              .children(tooltip.popup(h.div.class("kit-tooltip")))
          )
    }),
  DirectionProvider: (h, on) =>
    DirectionProvider(h, {
      props: { direction: on ? "rtl" : "ltr" },
      view: (provider) =>
        h.div
          .class("kit-row kit-direction")
          .attr("dir", provider.direction)
          .children(
            h.span
              .class("kit-arrow")
              .children("→"),
            bar(h, 30, true),
            bar(h, 18)
          )
    }),
  Dismissal: (h) =>
    h.div
      .class("kit-dismissal")
      .children(
        h.div
          .class("kit-layer kit-layer-back")
          .children(bar(h, 28)),
        h.div
          .class("kit-layer kit-layer-front")
          .children(bar(h, 24, true), bar(h, 16)),
        h.span
          .class("kit-keycap")
          .children("esc")
      ),
  Sortable: (h) =>
    h.div
      .class("kit-sortable-board")
      .children(
        h.div
          .class("kit-sortable-column")
          .children(bar(h, 20), bar(h, 14)),
        h.div.class("kit-sortable-column"),
        h.div
          .class("kit-sortable-card")
          .children(bar(h, 18, true))
      ),
  Swipe: (h) =>
    h.div
      .class("kit-swipe")
      .children(
        h.div
          .class("kit-swipe-row")
          .children(bar(h, 24, true), bar(h, 16))
      ),
  Typeahead: (h, on) => {
    const matched = typeaheadMatch(on)
    return h.div
      .class("kit-typeahead")
      .children(
        h.div
          .class("kit-typeahead-rows")
          .children(
            typeaheadItems.map(({ label }, index) =>
              h.div
                .key(label)
                .class("kit-typeahead-row")
                .attr(
                  "data-matched",
                  index === matched ? "" : undefined
                )
                .children(label)
            )
          ),
        h.span
          .class("kit-keycap")
          .children(typeaheadKey)
      )
  },
  Positioning: (h, on) => {
    const { anchor, box, side } = floating(on)
    const at = (
      rect: { readonly x: number; readonly y: number }
    ) => ({
      left: `${rect.x}px`,
      top: `${rect.y}px`
    })
    return h.div
      .class("kit-positioning")
      .attr("data-flipped", side === "bottom" ? undefined : "")
      .style({
        width: `${stage.width}px`,
        height: `${stage.height}px`
      })
      .children(
        h.span
          .class("kit-anchor")
          .style(at(anchor)),
        h.span
          .class("kit-floating")
          .style(at(box)),
        h.span.class("kit-edge")
      )
  },
  VirtualGrid: (h, on) =>
    VirtualGrid(h, {
      key: "VirtualGrid",
      props: {
        rows: {
          count: 1000,
          size: 12,
          overscan: 20,
          initialCount: 5
        },
        columns: {
          count: 1000,
          size: 24,
          overscan: 4,
          initialCount: 4
        }
      },
      view: (grid) =>
        grid.viewport(
          h.div.class("kit-scroll kit-virtual kit-virtual-grid")
        )
          .onMount(
            ScrollTo({ top: on ? 12 * 16 : 0, left: on ? 24 * 8 : 0 })
          )
          .children(
            grid.grid(h.div.class("kit-cells")).children(
              grid.body(h.div).children(
                grid.rows.map((row) =>
                  grid.row({
                    element: h.div.key(String(row)),
                    index: row
                  })
                    .children(
                      grid.columns.map((column) =>
                        grid.cell({
                          element: h.div.key(String(column)),
                          index: column
                        }).children(
                          String.fromCharCode(65 + (column % 26)) +
                            (row + 1)
                        )
                      )
                    )
                )
              )
            )
          )
    }),
  VirtualKeyboard: (h, on) =>
    h.div
      .class("kit-overlay kit-keyboard")
      .children(
        h.div
          .class("kit-input")
          .children(h.span.class("kit-caret")),
        // The keyboard covers as much of the picture as the band it
        // leaves would of the phone's screen.
        h.div
          .class("kit-keys")
          .style({
            height: `${Math.round(keyboardCover(on) * 100)}%`
          })
          .children(
            h.div.children(Array.from({ length: 12 }, () => h.span))
          )
      ),
  VirtualList: (h, on) =>
    VirtualList(h, {
      key: "VirtualList",
      props: {
        count: 10_000,
        itemSize: 12,
        measure: false,
        overscan: 20,
        initialCount: 5
      },
      view: (virtualList) =>
        virtualList.viewport(h.div.class("kit-scroll kit-virtual"))
          .onMount(ScrollTo({ top: on ? 12 * 16 : 0 }))
          .children(
            virtualList.list(h.div.class("kit-rows")).children(
              virtualList.items.map((index) =>
                virtualList.item({
                  element: h.div.key(String(index)),
                  index
                }).children(
                  h.span.children(String(index + 1).padStart(5, "0")),
                  bar(h, 30 + ((index * 7) % 20))
                )
              )
            )
          )
    })
}

export const tile = <M>(h: Html.H<M>, name: Module, on: boolean) =>
  pictures[name](h, on)
