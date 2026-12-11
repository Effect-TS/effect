import { describe, expect, it, vi } from "vitest"

const core = vi.hoisted(() => {
  type Listener = (data: { readonly eventName: string; readonly object: unknown }) => void

  class View {
    className = ""
    id = ""
    readonly style: Record<string, unknown> = {}
    readonly grid: Record<string, number> = {}
    dock: string | undefined = undefined
    focused = 0
    softInputDismissed = 0
    readonly animations: Array<Record<string, unknown>> = []
    readonly listeners = new Map<string, Set<Listener>>()
    on(name: string, listener: Listener) {
      let set = this.listeners.get(name)
      if (set === undefined) this.listeners.set(name, set = new Set())
      set.add(listener)
    }
    off(name: string, listener: Listener) {
      this.listeners.get(name)?.delete(listener)
    }
    notify(name: string) {
      for (const listener of Array.from(this.listeners.get(name) ?? [])) listener({ eventName: name, object: this })
    }
    focus() {
      this.focused++
      return true
    }
    dismissSoftInput() {
      this.softInputDismissed++
    }
    getLocationInWindow() {
      return { x: 10, y: 20 }
    }
    getActualSize() {
      return { width: 100, height: 40 }
    }
    animate(definition: Record<string, unknown>) {
      this.animations.push(definition)
      return Promise.resolve()
    }
  }

  // NativeScript raises `<name>Change` when a property's value changes.
  const observable = <C extends abstract new(...args: Array<any>) => View>(base: C, names: ReadonlyArray<string>) => {
    for (const name of names) {
      const key = Symbol(name)
      Object.defineProperty(base.prototype, name, {
        get(this: Record<symbol, unknown>) {
          return this[key]
        },
        set(this: View & Record<symbol, unknown>, value: unknown) {
          if (this[key] === value) return
          this[key] = value
          this.notify(`${name}Change`)
        }
      })
    }
    return base
  }

  class LayoutBase extends View {
    readonly children: Array<View> = []
    getChildrenCount() {
      return this.children.length
    }
    getChildIndex(child: View) {
      return this.children.indexOf(child)
    }
    addChild(child: View) {
      this.children.push(child)
    }
    insertChild(child: View, index: number) {
      this.children.splice(index, 0, child)
      return true
    }
    removeChild(child: View) {
      this.children.splice(this.children.indexOf(child), 1)
    }
  }
  class ContentView extends View {
    content: View | null = null
  }

  const run = vi.fn()
  const navigations: Array<{ readonly create: () => unknown }> = []

  const mod = {
    View,
    LayoutBase,
    ContentView,
    StackLayout: class StackLayout extends LayoutBase {},
    FlexboxLayout: class FlexboxLayout extends LayoutBase {},
    GridLayout: Object.assign(class GridLayout extends LayoutBase {}, {
      setRow: (view: View, value: number) => (view.grid["row"] = value),
      setColumn: (view: View, value: number) => (view.grid["col"] = value),
      setRowSpan: (view: View, value: number) => (view.grid["rowSpan"] = value),
      setColumnSpan: (view: View, value: number) => (view.grid["colSpan"] = value)
    }),
    WrapLayout: class WrapLayout extends LayoutBase {},
    AbsoluteLayout: class AbsoluteLayout extends LayoutBase {},
    DockLayout: Object.assign(class DockLayout extends LayoutBase {}, {
      setDock: (view: View, value: string) => (view.dock = value)
    }),
    ScrollView: class ScrollView extends ContentView {},
    Label: observable(class Label extends View {}, ["text"]),
    Button: observable(class Button extends View {}, ["text"]),
    TextField: observable(class TextField extends View {}, ["text"]),
    TextView: observable(class TextView extends View {}, ["text"]),
    SearchBar: observable(class SearchBar extends View {}, ["text"]),
    Switch: observable(class Switch extends View {}, ["checked"]),
    Slider: observable(class Slider extends View {}, ["value"]),
    Progress: observable(class Progress extends View {}, ["value"]),
    ActivityIndicator: class ActivityIndicator extends View {},
    Image: class Image extends View {},
    Page: class Page extends View {
      readonly actionBar = { title: "" }
      content: View | null = null
    },
    Frame: class Frame extends View {
      navigate(entry: { readonly create: () => unknown }) {
        navigations.push(entry)
      }
    },
    Application: { run }
  }
  return { mod, run, navigations }
})

vi.mock("@nativescript/core", () => core.mod)

import * as NativeScript from "@effect/ui-nativescript/NativeScript"
import * as NativeScriptCommand from "@effect/ui-nativescript/NativeScriptCommand"
import * as NativeScriptHost from "@effect/ui-nativescript/NativeScriptHost"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Head, Renderer, UiSchema } from "effect/ui"

type FakeView = InstanceType<typeof core.mod.View>
type FakeLayout = InstanceType<typeof core.mod.LayoutBase>
type Fields = Record<string, unknown>

const flush = () => new Promise((resolve) => setTimeout(resolve, 10))

const kids = (view: unknown): Array<FakeView> => (view as FakeLayout).children

const typeOf = (view: unknown): string => (view as object).constructor.name

const fields = (view: unknown): Fields => view as Fields

const withMounted = <Model, Msg>(
  mountIt: (root: FakeLayout) => Effect.Effect<Renderer.Root<Model, Msg, any>, never, any>,
  body: (root: FakeLayout, mounted: Renderer.Root<Model, Msg, any>) => Promise<void> | void
): Promise<void> => {
  const root = new core.mod.StackLayout()
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function*() {
        const mounted = yield* mountIt(root)
        yield* Effect.promise(async () => {
          await body(root, mounted)
        })
      })
    ) as Effect.Effect<void>
  )
}

describe("NativeScript vocabulary", () => {
  it("has a builder for every tag, and only containers take children", () => {
    for (const tag of NativeScript.containerTags) {
      expect(typeof (NativeScript.tags[tag] as unknown as { children: unknown }).children).toBe("function")
    }
    for (const tag of NativeScript.leafTags) {
      expect(NativeScript.tags[tag]).toBeInstanceOf(NativeScript.LeafElement)
      expect(NativeScript.tags[tag]).not.toBeInstanceOf(NativeScript.ContainerElement)
    }
  })

  it("rejects text in a container", () => {
    const stack = NativeScript.tags["stackLayout"] as unknown as NativeScript.ContainerElement<never>
    expect(() => stack.children("hello" as never)).toThrow(/can't hold text in the nativescript vocabulary/)
  })

  it("merges repeated style calls and maps setters to view properties", () => {
    const label = NativeScript.tags["label"]!
      .style({ padding: 4, color: "red" })
      .style({ color: "blue" })
      .enabled(false)
      .class("title")
    expect(label.elementProps["style"]).toEqual({ padding: 4, color: "blue" })
    expect(label.elementProps["isEnabled"]).toBe(false)
    expect(label.elementAttrs["class"]).toBe("title")
  })
})

describe("NativeScriptHost", { concurrent: false }, () => {
  it("mounts a tree of native views and dispatches taps", async () => {
    const Msg = UiSchema.TaggedEnum({ Tapped: {} })
    const Counter = NativeScript.component({
      name: "Counter",
      model: Schema.Struct({ count: Schema.Number }),
      message: Msg
    }).make({
      init: () => ({ count: 0 }),
      update: { Tapped: ($) => $.evolve({ count: (n) => n + 1 }) },
      view: (h, model) =>
        h.stackLayout.class("counter").children(
          h.label.id("count").text(`Count: ${model.count}`),
          h.button.text("+1").on("tap", Msg.Tapped())
        )
    })

    await withMounted(
      (root) => NativeScriptHost.mountEffect(Counter, {}, root as never),
      async (root, mounted) => {
        const [stack] = kids(root)
        expect(typeOf(stack)).toBe("StackLayout")
        expect(stack!.className).toBe("counter")
        const [label, button] = kids(stack)
        expect(typeOf(label)).toBe("Label")
        expect(label!.id).toBe("count")
        expect(fields(label)["text"]).toBe("Count: 0")
        expect(fields(button)["text"]).toBe("+1")

        button!.notify("tap")
        button!.notify("tap")
        await flush()
        expect(mounted.model()).toEqual({ count: 2 })
        expect(fields(label)["text"]).toBe("Count: 2")
      }
    )
  })

  it("keeps native children in the tree's order as children come and go", async () => {
    const Msg = UiSchema.TaggedEnum({ Set: { items: Schema.Array(Schema.String) } })
    const List = NativeScript.component({
      name: "List",
      model: Schema.Struct({ items: Schema.Array(Schema.String) }),
      message: Msg
    }).make({
      init: () => ({ items: ["a", "b", "c"] }),
      update: { Set: ($, { items }) => $.evolve({ items: () => items }) },
      view: (h, model) =>
        h.stackLayout.children(
          ...model.items.map((item) => h.label.key(item).text(item))
        )
    })

    await withMounted(
      (root) => NativeScriptHost.mountEffect(List, {}, root as never),
      async (root, mounted) => {
        const stack = kids(root)[0]!
        const texts = () => kids(stack).map((view) => fields(view)["text"])
        expect(texts()).toEqual(["a", "b", "c"])

        mounted.send(Msg.Set({ items: ["c", "a", "d", "b"] }))
        await flush()
        expect(texts()).toEqual(["c", "a", "d", "b"])

        mounted.send(Msg.Set({ items: ["d"] }))
        await flush()
        expect(texts()).toEqual(["d"])
      }
    )
  })

  it("puts a container's first view in a ContentView or ScrollView", async () => {
    const Msg = UiSchema.TaggedEnum({ Toggled: {} })
    const Toggle = NativeScript.component({
      name: "Toggle",
      model: Schema.Struct({ on: Schema.Boolean }),
      message: Msg
    }).make({
      init: () => ({ on: true }),
      update: { Toggled: ($) => $.evolve({ on: (on) => !on }) },
      view: (h, model) =>
        h.scrollView.children(
          model.on && h.label.text("first"),
          h.button.text("second")
        )
    })

    await withMounted(
      (root) => NativeScriptHost.mountEffect(Toggle, {}, root as never),
      async (root, mounted) => {
        const scroll = kids(root)[0] as unknown as { content: FakeView | null }
        expect(typeOf(scroll)).toBe("ScrollView")
        expect(fields(scroll.content)["text"]).toBe("first")

        mounted.send(Msg.Toggled())
        await flush()
        expect(fields(scroll.content)["text"]).toBe("second")

        mounted.send(Msg.Toggled())
        await flush()
        expect(fields(scroll.content)["text"]).toBe("first")
      }
    )
  })

  it("applies attributes, styles, grid and dock placement", async () => {
    const Msg = UiSchema.TaggedEnum({ Shrunk: {} })
    const Layout = NativeScript.component({
      name: "Layout",
      model: Schema.Struct({ big: Schema.Boolean }),
      message: Msg
    }).make({
      init: () => ({ big: true }),
      update: { Shrunk: ($) => $.evolve({ big: false }) },
      view: (h, model) =>
        h.gridLayout.rows("auto, *").columns("*, *").children(
          h.label
            .text("cell")
            .row(1)
            .col(1)
            .colSpan(2)
            .style(model.big ? { fontSize: 24, color: "red" } : { color: "blue" })
            .on("tap", Msg.Shrunk()),
          h.dockLayout.dock("top")
        )
    })

    await withMounted(
      (root) => NativeScriptHost.mountEffect(Layout, {}, root as never),
      async (root) => {
        const grid = kids(root)[0]!
        expect(fields(grid)["rows"]).toBe("auto, *")
        expect(fields(grid)["columns"]).toBe("*, *")
        const [label, dock] = kids(grid)
        expect(label!.grid).toEqual({ row: 1, col: 1, colSpan: 2 })
        expect(label!.style).toEqual({ fontSize: 24, color: "red" })
        expect(dock!.dock).toBe("top")

        label!.notify("tap")
        await flush()
        expect(label!.style).toEqual({ fontSize: "unset", color: "blue" })
      }
    )
  })

  it("dispatches change events with plain payloads and reverts edits the Model rejects", async () => {
    const Msg = UiSchema.TaggedEnum({
      Typed: { value: Schema.String },
      Submitted: { value: Schema.String },
      Switched: { checked: Schema.Boolean },
      Slid: { value: Schema.Number }
    })
    const Form = NativeScript.component({
      name: "Form",
      model: Schema.Struct({
        draft: Schema.String,
        submitted: Schema.String,
        on: Schema.Boolean,
        level: Schema.Number
      }),
      message: Msg
    }).make({
      init: () => ({ draft: "", submitted: "", on: false, level: 5 }),
      update: {
        Typed: ($, { value }) => /\d/.test(value) ? $.model : $.evolve({ draft: () => value }),
        Submitted: ($, { value }) => $.evolve({ submitted: () => value }),
        Switched: ($, { checked }) => $.evolve({ on: () => checked }),
        Slid: ($, { value }) => $.evolve({ level: () => value })
      },
      view: (h, model) =>
        h.stackLayout.children(
          h.textField
            .text(model.draft)
            .hint("Title")
            .on("textChange", ({ value }) => Msg.Typed({ value }))
            .on("returnPress", ({ value }) => Msg.Submitted({ value })),
          h.switch.checked(model.on).on("checkedChange", ({ checked }) => Msg.Switched({ checked })),
          h.slider.value(model.level).maxValue(10).on("valueChange", ({ value }) => Msg.Slid({ value })),
          h.textView.text("fixed")
        )
    })

    await withMounted(
      (root) => NativeScriptHost.mountEffect(Form, {}, root as never),
      async (root, mounted) => {
        const [field, toggle, slider, fixed] = kids(kids(root)[0])
        expect(fields(field)["hint"]).toBe("Title")

        fields(field)["text"] = "Ship"
        await flush()
        expect(mounted.model()).toMatchObject({ draft: "Ship" })
        expect(fields(field)["text"]).toBe("Ship")

        fields(field)["text"] = "Ship 2"
        await flush()
        expect(mounted.model()).toMatchObject({ draft: "Ship" })
        expect(fields(field)["text"]).toBe("Ship")

        field!.notify("returnPress")
        await flush()
        expect(mounted.model()).toMatchObject({ submitted: "Ship" })

        fields(toggle)["checked"] = true
        await flush()
        expect(mounted.model()).toMatchObject({ on: true })

        fields(slider)["value"] = 7
        await flush()
        expect(mounted.model()).toMatchObject({ level: 7 })
        expect(fields(slider)["maxValue"]).toBe(10)

        fields(fixed)["text"] = "edited"
        expect(fields(fixed)["text"]).toBe("fixed")
      }
    )
  })

  it("runs ref Commands through NativeScript.Host", async () => {
    const Field = NativeScript.ref("field", "textField")
    const Missing = NativeScript.ref("missing", "label")
    const Msg = UiSchema.TaggedEnum({
      Go: {},
      Measured: { width: Schema.Number, missing: Schema.Boolean },
      Done: { found: Schema.Boolean }
    })
    const Page = NativeScript.component({
      name: "Page",
      model: Schema.Struct({ width: Schema.Number, missing: Schema.Boolean, found: Schema.Number }),
      message: Msg
    }).make({
      init: () => ({ width: 0, missing: false, found: 0 }),
      update: {
        Go: ($) =>
          $.run(
            NativeScriptCommand.focus(Field, ({ found }) => Msg.Done({ found })),
            NativeScriptCommand.blur(Field, ({ found }) => Msg.Done({ found })),
            NativeScriptCommand.animate(Field, { opacity: 0.5, duration: 200 }),
            NativeScriptCommand.measure(Field, (rect) =>
              Msg.Measured({ width: Option.isSome(rect) ? rect.value.width : -1, missing: false })),
            NativeScriptCommand.measure(Missing, (rect) =>
              Msg.Measured({ width: -1, missing: Option.isNone(rect) }))
          ),
        Measured: ($, { missing, width }) =>
          $.evolve({ width: (w) => Math.max(w, width), missing: (m) => m || missing }),
        Done: ($, { found }) => $.evolve({ found: (n) => found ? n + 1 : n })
      },
      view: (h) => h.stackLayout.children(h.textField.ref(Field), h.button.text("go").on("tap", Msg.Go()))
    })

    await withMounted(
      (root) => NativeScriptHost.mountEffect(Page, {}, root as never),
      async (root, mounted) => {
        const [field, button] = kids(kids(root)[0])
        button!.notify("tap")
        await flush()
        expect(field!.focused).toBe(1)
        expect(field!.softInputDismissed).toBe(1)
        expect(field!.animations).toEqual([{ opacity: 0.5, duration: 200 }])
        expect(mounted.model()).toEqual({ width: 100, missing: true, found: 2 })
      }
    )
  })

  it("reports the head's title, and stops dispatching once disposed", () => {
    const titles: Array<string> = []
    const host = NativeScriptHost.makeHost({ onTitle: (title) => titles.push(title) })
    host.head?.({ title: "Home" })
    host.head?.({ title: "Home" })
    host.head?.({ title: "Settings" })
    expect(titles).toEqual(["Home", "Settings"])

    const button = host.createElement("button", {}) as unknown as FakeView
    const dispatch = vi.fn(() => true)
    host.setEvents(button as never, { tap: "Tapped" }, dispatch, {})
    button.notify("tap")
    expect(dispatch).toHaveBeenCalledWith("tap", "Tapped", {})
    host.dispose()
    button.notify("tap")
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it("provides the renderer and NativeScript.Host from layer", async () => {
    const services = await Effect.runPromise(
      Effect.all([Effect.service(Renderer.Renderer), Effect.service(NativeScript.Host)]).pipe(
        Effect.provide(NativeScriptHost.layer())
      )
    )
    expect(services[0].host.elements).toEqual([NativeScript.name])
    expect(services[1].measure(new core.mod.View() as never)).toEqual({ x: 10, y: 20, width: 100, height: 40 })
  })

  it("creates custom view classes and rejects unknown tags", () => {
    class Chart extends core.mod.View {}
    const host = NativeScriptHost.makeHost({ elements: { chart: Chart as never } })
    expect(host.createElement("chart", {})).toBeInstanceOf(Chart)
    expect(() => host.createElement("div", {})).toThrow("Unknown NativeScript tag: <div>")
  })

  it("keeps text out of native views", () => {
    const host = NativeScriptHost.makeHost()
    const stack = host.createElement("stackLayout", {})
    const text = host.createText("")
    const label = host.createElement("label", {})
    host.insertBefore(stack, text, undefined)
    host.insertBefore(stack, label, text)
    expect(kids(stack)).toEqual([label])
    expect(host.nextOf(label)).toBe(text)
    host.remove(text)
    expect(host.parentOf(text)).toBeUndefined()
    expect(kids(stack)).toEqual([label])
  })

  it("runs an app in a Frame, Page and ContentView, with the head's title in the ActionBar", async () => {
    const Hello = NativeScript.component({
      name: "Hello",
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({ Noop: {} })
    }).make({
      init: () => ({}),
      update: { Noop: ($) => $.model },
      head: () => [Head.title("Hello")],
      view: (h) => h.label.text("hi")
    })
    NativeScriptHost.run(Hello, {}, { title: "Starting" })
    const { create } = core.run.mock.calls.at(-1)![0] as { readonly create: () => unknown }
    expect(typeOf(create())).toBe("Frame")
    const page = core.navigations.at(-1)!.create() as InstanceType<typeof core.mod.Page>
    await flush()
    const root = page.content as unknown as { content: FakeView | null }
    expect(typeOf(root)).toBe("ContentView")
    expect(fields(root.content)["text"]).toBe("hi")
    expect(page.actionBar.title).toBe("Hello")
  })
})
