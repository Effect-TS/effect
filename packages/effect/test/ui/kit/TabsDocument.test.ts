// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Assert } from "effect/testing"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { Tabs } from "effect/ui/kit"
import { container, resizeObservers, tick } from "./utils/document.ts"

const Message = UiSchema.TaggedEnum({ Selected: { value: Schema.String } })

const Page = Html.component({
  name: "Page",
  props: Schema.Struct({ activateOnFocus: Schema.optional(Schema.Boolean) }),
  model: Schema.Struct({ tab: Schema.String }),
  message: Message
}).make({
  init: () => ({ tab: "a" }),
  update: { Selected: ($, { value }) => ({ ...$.model, tab: value }) },
  view: (h, model) =>
    Tabs(h, {
      props: {
        value: model.tab,
        activateOnFocus: h.props.activateOnFocus,
        tabs: [{ value: "a" }, { value: "b" }, { value: "c" }, {
          value: "d",
          disabled: true
        }, { value: "e" }]
      },
      onEmit: { Selected: ({ value }) => Message.Selected({ value }) },
      view: (tabs) =>
        tabs.root(h.div.class("root")).children(
          tabs.list(h.div.class("list")).children(
            tabs.tab({ element: h.button.class("a"), value: "a" }).children(
              "A"
            ),
            tabs.tab({ element: h.button.class("b"), value: "b" }).children(
              "B"
            ),
            tabs.tab({ element: h.a.class("c").attr("href", "#c"), value: "c" })
              .children("C"),
            tabs.tab({ element: h.a.class("d").attr("href", "#d"), value: "d" })
              .children("D"),
            tabs.tab({ element: h.a.class("e"), value: "e" }).children("E"),
            tabs.indicator(h.span.class("indicator"))
          ),
          ["a", "b", "c", "d", "e"].map((value) =>
            tabs.panel({ element: h.div.class("panel"), value })?.children(
              value
            )
          )
        )
    })
})

const stub = (element: Element, values: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(element, key, { configurable: true, value })
  }
}
const rect = (left: number, top: number, width: number, height: number) => () =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top
  }) as DOMRect

const mountPageWith = Effect.fnUntraced(
  function*(props: { readonly activateOnFocus?: boolean }) {
    const app = yield* container
    yield* BrowserHost.mountEffect(Page, props, app)
    yield* tick
    const get = (name: string) => app.querySelector<HTMLElement>("." + name)!
    const panels = () => Array.from(app.querySelectorAll(".panel"), (panel) => panel.textContent)
    return { get, panels }
  }
)
const mountPage = Effect.suspend(() => mountPageWith({}))

const key = (
  target: Element,
  key: string,
  init: KeyboardEventInit = {},
  type = "keydown"
) => {
  const event = new KeyboardEvent(type, {
    key,
    bubbles: true,
    cancelable: true,
    composed: true,
    ...init
  })
  target.dispatchEvent(event)
  return event.defaultPrevented
}
const clicked = (target: Element) => {
  const event = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    composed: true
  })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

describe("Tabs in a document", { concurrent: false }, () => {
  it.effect("the arrow keys move focus and the roving tab, and a click swaps the panels", () =>
    Effect.gen(function*() {
      const { get, panels } = yield* mountPage
      get("a").focus()
      Assert.isTrue(key(get("a"), "ArrowRight"))
      yield* tick
      Assert.strictEquals(document.activeElement, get("b"))
      Assert.equals(
        ["a", "b", "c", "d", "e"].map((id) => get(id).tabIndex),
        [-1, 0, -1, -1, -1]
      )
      key(get("b"), "End")
      yield* tick
      Assert.strictEquals(document.activeElement, get("e"))

      Assert.isFalse(clicked(get("b")))
      yield* tick
      Assert.strictEquals(get("b").getAttribute("aria-selected"), "true")
      Assert.strictEquals(get("root").dataset.activationDirection, "right")
      Assert.equals(panels(), ["b"])
      Assert.isNull(
        document.querySelector("[data-starting-style], [data-ending-style]")
      )
    }).pipe(Effect.scoped))

  it.effect("a panel without an exit animation leaves before the next paint, and one an observer animates stays until it finishes", () =>
    Effect.gen(function*() {
      const { get } = yield* mountPage
      const drawn = () =>
        Array.from(
          get("root").querySelectorAll(".panel:not([hidden])"),
          (panel) => panel.textContent
        ).join()
      // The page can only paint once the click's microtasks have run.
      const microtasks = Effect.promise(async () => {
        for (let index = 0; index < 20; index++) await undefined
      })

      clicked(get("b"))
      yield* microtasks
      Assert.strictEquals(drawn(), "b")

      const exits: Array<Promise<Animation>> = []
      const observer = new MutationObserver((records) => {
        for (const { target } of records) {
          if ((target as Element).hasAttribute("data-ending-style")) {
            exits.push(
              (target as Element).animate([{ opacity: 1 }, { opacity: 0 }], 200)
                .finished
            )
          }
        }
      })
      observer.observe(get("root"), {
        subtree: true,
        attributeFilter: ["data-ending-style"]
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => observer.disconnect()))
      clicked(get("c"))
      yield* microtasks
      Assert.strictEquals(drawn(), "b,c")
      yield* Effect.promise(() => Promise.all(exits))
      yield* tick
      Assert.strictEquals(drawn(), "c")
    }).pipe(Effect.scoped))

  it.effect("without a DirectionProvider, a direction change under a focused tab applies to the next key", () =>
    Effect.gen(function*() {
      const { get } = yield* mountPage
      get("b").focus()
      yield* tick
      get("root").style.direction = "rtl"
      yield* tick
      Assert.isTrue(key(get("b"), "ArrowLeft"))
      yield* tick
      Assert.strictEquals(document.activeElement, get("c"))
    }).pipe(Effect.scoped))

  it.effect("with activateOnFocus, focus during a secondary press doesn't select, and focus after the press ends does", () =>
    Effect.gen(function*() {
      const { get } = yield* mountPageWith({ activateOnFocus: true })
      const press = (tab: HTMLElement, type: string, button = 2) =>
        tab.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            button
          })
        )
      let mousedowns = 0
      const cancel = (event: Event) => event.preventDefault()
      const count = () => mousedowns++
      document.addEventListener("pointerdown", cancel)
      document.addEventListener("mousedown", count)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          document.removeEventListener("pointerdown", cancel)
          document.removeEventListener("mousedown", count)
        })
      )
      const selected = () => ["a", "b", "c", "d", "e"].filter((id) => get(id).getAttribute("aria-selected") === "true")
      const focusFrom = function*(tab: HTMLElement) {
        get("a").focus()
        yield* tick
        tab.focus()
        yield* tick
        Assert.strictEquals(document.activeElement, tab)
      }

      get("d").focus()
      yield* tick
      Assert.equals(selected(), ["a"])

      for (
        const [end, id, button] of [["pointercancel", "b", 2], [
          "pointerup",
          "c",
          1
        ]] as const
      ) {
        press(get(id), "pointerdown", button)
        yield* focusFrom(get(id))
        key(get(id), "Home")
        yield* tick
        yield* focusFrom(get(id))
        Assert.equals(selected(), ["a"])
        get("e").focus()
        yield* tick
        Assert.equals(selected(), ["e"])
        press(get(id), end, button)
        get(id).focus()
        yield* tick
        Assert.equals(selected(), [id])
      }

      get("c").focus()
      yield* tick
      press(get("b"), "pointerdown", 0)
      get("b").focus()
      yield* tick
      Assert.equals(selected(), ["b"])
      Assert.strictEquals(mousedowns, 0)
    }).pipe(Effect.scoped))

  it.effect("Space clicks a tab once, even held, with its modifiers, and Enter is left native except on an <a> without an href", () =>
    Effect.gen(function*() {
      const { get } = yield* mountPage
      const clicks: Array<string> = []
      const record = (event: MouseEvent) =>
        clicks.push(
          (event.target as Element).className + (event.ctrlKey ? "+ctrl" : "")
        )
      document.addEventListener("click", record)
      yield* Effect.addFinalizer(() => Effect.sync(() => document.removeEventListener("click", record)))

      Assert.isTrue(key(get("b"), " "))
      Assert.isTrue(key(get("b"), " ", { repeat: true }))
      Assert.isTrue(key(get("b"), " ", {}, "keyup"))
      yield* tick
      Assert.equals(clicks, ["b"])
      Assert.strictEquals(get("b").getAttribute("aria-selected"), "true")

      Assert.isTrue(key(get("c"), " ", { ctrlKey: true }))
      Assert.isFalse(key(get("c"), " ", {}, "keyup"))
      yield* tick
      Assert.equals(clicks, ["b", "c+ctrl"])
      Assert.strictEquals(get("c").getAttribute("aria-selected"), "true")

      Assert.isTrue(key(get("d"), " "))
      Assert.isTrue(clicked(get("d")))
      Assert.isFalse(key(get("d"), "Enter"))
      yield* tick
      Assert.equals(clicks, ["b", "c+ctrl", "d"])
      Assert.strictEquals(get("c").getAttribute("aria-selected"), "true")

      Assert.isFalse(key(get("a"), "Enter"))
      Assert.isFalse(key(get("c"), "Enter"))
      Assert.isTrue(key(get("e"), "Enter"))
      Assert.isTrue(key(get("e"), "Enter", { repeat: true }))
      yield* tick
      Assert.equals(clicks, ["b", "c+ctrl", "d", "e"])
      Assert.strictEquals(get("e").getAttribute("aria-selected"), "true")
    }).pipe(Effect.scoped))

  it.effect("the indicator is measured against the list, through a scaled list, and again on resize", () =>
    Effect.gen(function*() {
      const { resize } = yield* resizeObservers
      const { get } = yield* mountPage
      const list = get("list")
      const indicator = get("indicator")
      Assert.isTrue(indicator.hidden)

      stub(list, {
        offsetWidth: 300,
        offsetHeight: 40,
        scrollWidth: 300,
        scrollHeight: 40,
        getBoundingClientRect: rect(100, 50, 600, 80)
      })
      for (const [id, offsetLeft] of [["a", 0], ["b", 80]] as const) {
        stub(get(id), {
          offsetLeft,
          offsetTop: 4,
          offsetWidth: 60,
          offsetHeight: 32,
          offsetParent: list,
          getBoundingClientRect: rect(
            100 + 2 * (offsetLeft + 0.25),
            58,
            120,
            64
          )
        })
      }
      resize()
      yield* tick
      Assert.isFalse(indicator.hidden)
      const vars = () =>
        ["left", "right", "top", "bottom", "width", "height"].map((name) =>
          indicator.style.getPropertyValue("--active-tab-" + name)
        )
      Assert.equals(vars(), [
        "0.25px",
        "239.75px",
        "4px",
        "4px",
        "60px",
        "32px"
      ])

      clicked(get("b"))
      yield* tick
      Assert.equals(vars(), [
        "80.25px",
        "159.75px",
        "4px",
        "4px",
        "60px",
        "32px"
      ])

      stub(get("b"), {
        offsetWidth: 100,
        getBoundingClientRect: rect(400, 58, 200, 64)
      })
      resize()
      Assert.equals(vars(), [
        "80px",
        "120px",
        "4px",
        "4px",
        "100px",
        "32px"
      ])
    }).pipe(Effect.scoped))
})
