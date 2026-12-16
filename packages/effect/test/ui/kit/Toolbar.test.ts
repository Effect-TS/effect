import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Assert } from "effect/testing"
import { Component, type Mount, View } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlScene } from "effect/ui/html/testing"
import { DirectionProvider, Toolbar, type ToolbarProps } from "effect/ui/kit"
import { Locator, Story } from "effect/ui/testing"

type Parts = Component.Headless.Parts<typeof Toolbar>
type H = View.Helper<never, ToolbarProps> & View.Tags<Html.Elements, never>

const standIn = {
  elements: Html,
  view: (toolbar: Parts, h: H) =>
    toolbar.root(h.div.class("toolbar")).children(
      toolbar.button({
        element: h.button.attr("aria-label", "bold"),
        value: "bold"
      }),
      toolbar.group({ element: h.div.class("format"), value: "format" })
        .children(
          toolbar.button({
            element: h.button.attr("aria-label", "italic"),
            value: "italic"
          }),
          toolbar.button({
            element: h.button.attr("aria-label", "underline"),
            value: "underline"
          })
        ),
      toolbar.separator(h.div.class("separator")),
      toolbar.link({
        element: h.a.attrs({ "aria-label": "help", href: "/help" }),
        value: "help"
      }),
      toolbar.input({
        element: h.input.attr("aria-label", "search"),
        value: "search"
      })
    )
}

const values = ["bold", "italic", "underline", "help", "search"]

const props = (overrides: Partial<ToolbarProps> = {}): ToolbarProps => ({
  items: [
    { value: "bold" },
    { value: "italic", group: "format" },
    { value: "underline", group: "format" },
    { value: "help" },
    { value: "search" }
  ],
  groups: [{ value: "format" }],
  ...overrides
})

const root = Locator.attr("class", "toolbar")
const group = Locator.attr("class", "format")
const separator = Locator.attr("class", "separator")
const item = (value: string) => Locator.attr("aria-label", value)
const h = View.makeHelper<never, {}, Html.Elements>({}, Html)

// The root's mount, which reports its CSS direction.
const trackDirection = (
  scene: { readonly get: (locator: Locator.Locator) => Locator.Node }
) =>
  (scene.get(root) as unknown as View.Element<unknown>).owned?.find((layer) => layer.mount !== undefined)
    ?.mount as unknown as Mount.Issued<unknown, never, never, unknown>
const makeScene = (overrides: Partial<ToolbarProps> = {}) =>
  HtmlScene.make(Toolbar, props(overrides), standIn).pipe(
    Effect.map((scene) => scene.expectMount(trackDirection(scene)))
  )
type Scene = Effect.Success<ReturnType<typeof makeScene>>

interface Moved {
  readonly to: string
  readonly leaving?: { readonly from: string; readonly caret: number }
}

const moved = (scene: Scene): ReadonlyArray<Moved> =>
  scene.current.pending.map(({ command }) => {
    scene.resolve(command as never, Component.noop as never)
    const { leaving, ref } = command.args as {
      readonly ref: { readonly key: string }
      readonly leaving?: {
        readonly ref: { readonly key: string }
        readonly caret: number
      }
    }
    const key = (ref: { readonly key: string }) => ref.key.replace(/^ToolbarItem\[(.*)\]$/, "$1")
    return leaving === undefined
      ? { to: key(ref) }
      : {
        to: key(ref),
        leaving: { from: key(leaving.ref), caret: leaving.caret }
      }
  })
const tabStops = (scene: Scene) => values.filter((value) => scene.get(item(value)).attrs?.tabindex === "0")

describe("Toolbar", () => {
  it.effect("the parts carry the orientation and the disabled state of the toolbar, the group and the item", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene()
      Assert.equals(scene.get(root).attrs, {
        class: "toolbar",
        role: "toolbar",
        "aria-orientation": "horizontal",
        "data-orientation": "horizontal"
      })
      Assert.equals(scene.get(group).attrs, {
        class: "format",
        role: "group",
        "data-orientation": "horizontal"
      })
      Assert.equals(scene.get(separator).attrs, {
        class: "separator",
        role: "separator",
        "aria-orientation": "vertical",
        "data-orientation": "vertical"
      })
      Assert.equals(scene.get(item("bold")).attrs, {
        "aria-label": "bold",
        "data-orientation": "horizontal",
        tabindex: "0",
        type: "button",
        "data-focusable": ""
      })
      Assert.equals(scene.get(item("help")).attrs, {
        "aria-label": "help",
        href: "/help",
        "data-orientation": "horizontal",
        tabindex: "-1"
      })
      Assert.equals(scene.get(item("search")).attrs, {
        "aria-label": "search",
        "data-orientation": "horizontal",
        tabindex: "-1",
        "data-focusable": ""
      })

      scene.props(
        props({
          groups: [{ value: "format", disabled: true }],
          orientation: "vertical"
        })
      )
      assert.deepInclude(scene.get(root).attrs, {
        "aria-orientation": "vertical",
        "data-orientation": "vertical"
      })
      assert.deepInclude(scene.get(group).attrs, {
        "data-orientation": "vertical",
        "data-disabled": ""
      })
      assert.deepInclude(scene.get(separator).attrs, {
        "aria-orientation": "horizontal",
        "data-orientation": "horizontal"
      })
      assert.deepInclude(scene.get(item("italic")).attrs, {
        "aria-disabled": "true",
        "data-disabled": ""
      })
      Assert.isUndefined(scene.get(item("italic")).attrs?.disabled)
      Assert.isUndefined(scene.get(item("bold")).attrs?.["data-disabled"])

      scene.props(props({ disabled: true }))
      assert.deepInclude(scene.get(root).attrs, { "data-disabled": "" })
      assert.deepInclude(scene.get(group).attrs, { "data-disabled": "" })
      assert.deepInclude(scene.get(item("bold")).attrs, {
        "aria-disabled": "true",
        "data-disabled": ""
      })
      assert.deepInclude(scene.get(item("search")).attrs, {
        "aria-disabled": "true",
        "data-disabled": "",
        readonly: ""
      })
      Assert.isUndefined(scene.get(item("help")).attrs?.["data-disabled"])

      scene.props(props({
        items: [
          { value: "bold", disabled: true, focusableWhenDisabled: false },
          { value: "italic", group: "format" },
          { value: "underline", group: "format" },
          { value: "help" },
          { value: "search", disabled: true, focusableWhenDisabled: false }
        ]
      }))
      assert.deepInclude(scene.get(item("bold")).attrs, {
        disabled: "",
        "data-disabled": ""
      })
      Assert.isUndefined(scene.get(item("bold")).attrs?.["data-focusable"])
      Assert.isUndefined(scene.get(item("bold")).attrs?.["aria-disabled"])
      assert.deepInclude(scene.get(item("search")).attrs, {
        disabled: "",
        "data-disabled": ""
      })
      Assert.isUndefined(scene.get(item("search")).attrs?.readonly)
    }))

  it.effect("the tab stop is the first item that takes focus, follows focus, and falls back when its item leaves", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene({
        items: [
          { value: "bold", disabled: true, focusableWhenDisabled: false },
          { value: "italic", group: "format", disabled: true },
          { value: "underline", group: "format" },
          { value: "help" },
          { value: "search" }
        ]
      })
      Assert.equals(tabStops(scene), ["italic"])
      scene.focus(item("search"))
      Assert.equals(tabStops(scene), ["search"])
      scene.props(props({
        disabled: true,
        items: props().items.map((entry) =>
          entry.value === "help"
            ? entry
            : { ...entry, focusableWhenDisabled: false }
        )
      }))
      Assert.equals(tabStops(scene), ["help"])
      scene.props(props())
      Assert.equals(tabStops(scene), ["search"])
    }))

  it.effect("the arrow keys of the orientation, Home and End move focus over the items that take focus", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene({
        items: [
          { value: "bold" },
          {
            value: "italic",
            group: "format",
            disabled: true,
            focusableWhenDisabled: false
          },
          { value: "underline", group: "format", disabled: true },
          { value: "help" },
          { value: "search" }
        ]
      })
      const press = (
        from: string,
        key: string,
        details?: Parameters<Scene["keydown"]>[2]
      ) => moved(scene.keydown(item(from), key, details))

      Assert.equals(
        moved(
          scene.keydown(item("bold"), "ArrowRight").expectDefaultPrevented()
        ),
        [{
          to: "underline"
        }]
      )
      Assert.equals(tabStops(scene), ["underline"])
      Assert.equals(press("bold", "ArrowLeft"), [{ to: "search" }])
      Assert.equals(press("underline", "End"), [{ to: "search" }])
      Assert.equals(press("help", "Home"), [{ to: "bold" }])
      scene.keydown(item("bold"), "ArrowDown").expectIgnored()
        .expectDefaultPrevented(false)
      scene.keydown(item("bold"), "ArrowRight", { ctrl: true }).expectIgnored()
        .expectDefaultPrevented(false)
      scene.keydown(item("help"), "ArrowRight", { shift: true }).expectIgnored()
        .expectDefaultPrevented(false)
      scene.keydown(item("bold"), "Enter").expectIgnored()
        .expectDefaultPrevented(false)

      scene.props(props({ orientation: "vertical", loopFocus: false }))
      Assert.equals(press("bold", "ArrowDown"), [{ to: "italic" }])
      Assert.equals(press("bold", "ArrowUp"), [])
      scene.keydown(item("bold"), "ArrowRight").expectIgnored()

      scene.props(props()).shared(DirectionProvider, { direction: "rtl" })
      Assert.equals(press("italic", "ArrowLeft"), [{
        to: "underline"
      }])
      Assert.equals(press("italic", "ArrowRight"), [{ to: "bold" }])

      // Without a provider, the root's CSS direction decides.
      const css = yield* makeScene()
      css.mounted(trackDirection(css), true as never)
      Assert.equals(moved(css.keydown(item("bold"), "ArrowLeft")), [{
        to: "italic"
      }])
      css.shared(DirectionProvider, { direction: "ltr" })
      Assert.equals(moved(css.keydown(item("bold"), "ArrowLeft")), [{
        to: "search"
      }])
    }))

  it.effect("in a text input the arrow keys leave only from the edge of the text, and the default is never cancelled", () =>
    Effect.gen(function*() {
      const scene = yield* makeScene()
      const press = (
        key: string,
        start: number | null,
        end: number | null = start
      ) =>
        moved(
          scene.keydown(item("search"), key, {
            selectionStart: start,
            selectionEnd: end
          }).expectDefaultPrevented(false)
        )

      Assert.equals(press("ArrowLeft", 0), [{ to: "help" }])
      Assert.equals(tabStops(scene), ["help"])
      scene.keydown(item("search"), "ArrowLeft", {
        selectionStart: 2,
        selectionEnd: 2
      }).expectDefaultPrevented(false)
      Assert.equals(moved(scene), [])
      Assert.equals(press("ArrowRight", 3), [{
        to: "bold",
        leaving: { from: "search", caret: 3 }
      }])
      Assert.equals(tabStops(scene), ["help"])
      Assert.equals(press("ArrowRight", null), [{ to: "bold" }])
      scene.keydown(item("search"), "ArrowRight", {
        selectionStart: 0,
        selectionEnd: 3
      }).expectIgnored()
      scene.keydown(item("search"), "ArrowLeft", {
        selectionStart: 0,
        selectionEnd: 0,
        shift: true
      }).expectIgnored()
      scene.keydown(item("search"), "Home", {
        selectionStart: 3,
        selectionEnd: 3
      })
        .expectIgnored()
      scene.keydown(item("search"), "ArrowLeft", {
        selectionStart: 0,
        selectionEnd: 0,
        composing: true
      }).expectIgnored()

      scene.props(props()).shared(DirectionProvider, { direction: "rtl" })
      scene.keydown(item("search"), "ArrowRight", {
        selectionStart: 2,
        selectionEnd: 2
      })
      Assert.equals(moved(scene), [])
      Assert.equals(press("ArrowLeft", 2), [{
        to: "bold",
        leaving: { from: "search", caret: 2 }
      }])
    }))

  it("the parts' own attributes win over the consumer's, invalid items or groups fail, and isDisabled resolves them", () => {
    const parts = (overrides: Partial<ToolbarProps> = {}) =>
      Story.parts(Toolbar, {
        model: { active: null, rtl: false },
        props: props(overrides)
      })
    const owned = {
      tabindex: "3",
      "aria-disabled": "true",
      "data-orientation": "x",
      "data-disabled": "x",
      "data-focusable": "x"
    } as const
    const button = h.button.class("tool").attrs({
      ...owned,
      title: "Bold",
      type: "submit"
    }).disabled(true)
    Assert.equals(
      View.build(parts().button({ element: button, value: "bold" }), []).attrs,
      {
        class: "tool",
        title: "Bold",
        type: "button",
        tabindex: "0",
        "data-orientation": "horizontal",
        "data-focusable": ""
      }
    )
    const after = parts({
      items: [{ value: "bold", focusableWhenDisabled: false }]
    })
      .button({ element: h.button.class("tool"), value: "bold" })
      .attrs({ "aria-disabled": "true", "data-disabled": "" })
      .disabled(true)
    Assert.equals(View.build(after, []).attrs, {
      class: "tool",
      type: "button",
      tabindex: "0",
      "data-orientation": "horizontal"
    })
    const input = h.input.class("field").attrs({
      ...owned,
      placeholder: "Search"
    }).disabled(true)
    Assert.equals(
      View.build(parts().input({ element: input, value: "search" }), []).attrs,
      {
        class: "field",
        placeholder: "Search",
        tabindex: "-1",
        "data-orientation": "horizontal",
        "data-focusable": ""
      }
    )
    Assert.equals(
      View.build(
        parts().link({
          element: h.a.class("link").attrs({
            tabindex: "4",
            "data-orientation": "x"
          }),
          value: "help"
        }),
        []
      )
        .attrs,
      { class: "link", tabindex: "-1", "data-orientation": "horizontal" }
    )
    const div = h.div.class("own").attrs({
      role: "list",
      "aria-orientation": "x",
      "data-orientation": "x",
      "data-disabled": "x"
    } as Record<string, string>)
    Assert.equals(View.build(parts().root(div), []).attrs, {
      class: "own",
      role: "toolbar",
      "aria-orientation": "horizontal",
      "data-orientation": "horizontal"
    })
    Assert.equals(
      View.build(parts().group({ element: div, value: "format" }), []).attrs,
      {
        class: "own",
        role: "group",
        "aria-orientation": "x",
        "data-orientation": "horizontal"
      }
    )
    Assert.equals(
      View.build(
        parts().separator(
          h.div.class("own").attrs({
            role: "none",
            "aria-orientation": "x",
            "data-orientation": "x"
          } as Record<string, string>)
        ),
        []
      ).attrs,
      {
        class: "own",
        role: "separator",
        "aria-orientation": "vertical",
        "data-orientation": "vertical"
      }
    )

    Assert.match(
      Assert.throws(() => parts().button({ element: h.button, value: "strike" }), Error).message,
      /no item with value "strike"/
    )
    Assert.match(
      Assert.throws(() => parts().group({ element: h.div, value: "align" }), Error).message,
      /no group with value "align"/
    )
    Assert.match(
      Assert.throws(() => parts({ items: [{ value: "bold" }, { value: "bold" }] }), Error).message,
      /two items have the value "bold"/
    )
    Assert.match(
      Assert.throws(() => parts({ items: [{ value: "bold", group: "align" }] }), Error).message,
      /the item "bold" names the group "align", which isn't in groups/
    )
    const resolved = parts({ groups: [{ value: "format", disabled: true }] })
    Assert.equals(values.map(resolved.isDisabled), [
      false,
      true,
      true,
      false,
      false
    ])
  })
})
