import { describe, expect, it, vi } from "vitest"

const openUrl = vi.hoisted(() => vi.fn((_url: string) => true))
const action = vi.hoisted(() => vi.fn(async (_options: unknown): Promise<string> => "Cancel"))

vi.mock("@nativescript/core", () => ({
  Application: {
    run: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    getRootView: () => undefined,
    systemAppearance: () => "light",
    systemAppearanceChangedEvent: "systemAppearanceChanged",
    orientationChangedEvent: "orientationChanged",
    resumeEvent: "resume",
    suspendEvent: "suspend"
  },
  CSSType: () => (cls: unknown) => cls,
  Frame: vi.fn(),
  Page: vi.fn(),
  Screen: { mainScreen: { widthDIPs: 390, heightDIPs: 844 } },
  Utils: { openUrl },
  Dialogs: { action },
  colorProperty: { setNative: Symbol("color:setNative") }
}))

vi.mock("@triniwiz/nativescript-masonkit", () => {
  class StubView {
    readonly stub = true
  }
  const names = [
    "A",
    "Abbr",
    "Address",
    "Article",
    "Aside",
    "B",
    "Bdi",
    "Bdo",
    "Blockquote",
    "Br",
    "Cite",
    "Code",
    "Dd",
    "Del",
    "Details",
    "Dfn",
    "Div",
    "Dl",
    "Dt",
    "Em",
    "Fieldset",
    "Figcaption",
    "Figure",
    "Footer",
    "Form",
    "Header",
    "Hgroup",
    "Hr",
    "I",
    "Img",
    "Input",
    "Ins",
    "Legend",
    "Link",
    "Main",
    "Mark",
    "Nav",
    "Ol",
    "Output",
    "P",
    "Picture",
    "Pre",
    "Q",
    "S",
    "Samp",
    "Scroll",
    "Section",
    "Small",
    "Span",
    "Strong",
    "Sub",
    "Summary",
    "Sup",
    "TextArea",
    "Time",
    "U",
    "Ul",
    "Var"
  ]
  const mod: Record<string, unknown> = {
    View: Object.assign(class extends StubView {}, { preflight: false })
  }
  for (const name of names) mod[name] = class extends StubView {}
  return mod
})

import { getDefaultElementRegistry } from "@effect/ui-nativescript/internal/elements"
import { makeNativeMediaQueries } from "@effect/ui-nativescript/internal/services"
import * as MasonHost from "@effect/ui-nativescript/MasonHost"
import { TestDialogPresenter, TestMasonView } from "@effect/ui-nativescript/testing"
import { Ol, Ul } from "@triniwiz/nativescript-masonkit"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Route, Router, UiSchema } from "effect/ui"
import * as Component from "effect/ui/Component"
import { Html } from "effect/ui/html"
import * as Mount from "effect/ui/Mount"

const flush = () => new Promise((resolve) => setTimeout(resolve, 10))

const mockHost = (extra?: MasonHost.MakeHostOptions) => {
  const dialogs = TestDialogPresenter.make()
  const host = MasonHost.makeHost({
    createElement: (tag) => TestMasonView.make(tag),
    dialogPresenter: dialogs.presenter,
    ...extra
  })
  return { host, dialogs }
}

const byId = (root: TestMasonView.TestMasonView, id: string) => TestMasonView.find(root, (v) => v.id === id)[0]!

describe("<dialog> and popover state", () => {
  it("presents a <dialog> from the controlled popoverOpen prop", () => {
    const { dialogs, host } = mockHost()
    const dialog = host.createElement("dialog", {})
    host.setProp(dialog, "popoverOpen", true)
    host.commit?.()
    expect(dialogs.openDialogs.get(dialog as never)?.mode).toBe("popover")

    host.setProp(dialog, "popoverOpen", false)
    host.commit?.()
    expect(dialogs.openDialogs.has(dialog as never)).toBe(false)
  })

  it("presents a <dialog> from the open attribute", () => {
    const { dialogs, host } = mockHost()
    const dialog = host.createElement("dialog", {})
    host.setAttr(dialog, "open", "", undefined)
    host.commit?.()
    expect(dialogs.openDialogs.get(dialog as never)?.mode).toBe(true)

    host.setAttr(dialog, "open", undefined, "")
    host.commit?.()
    expect(dialogs.openDialogs.has(dialog as never)).toBe(false)
  })

  it("hides a closed non-dialog popover and never presents it", () => {
    const { dialogs, host } = mockHost()
    const toast = host.createElement("div", {}) as unknown as TestMasonView.TestMasonView
    host.setProp(toast as never, "popoverOpen", false)
    host.commit?.()
    expect(toast.style["display"]).toBe("none")
    expect(dialogs.openDialogs.size).toBe(0)

    host.setProp(toast as never, "popoverOpen", true)
    expect(toast.style["display"]).not.toBe("none")
    expect(toast.visibility).toBe("visible")
  })

  it("keeps an element hidden while it is both hidden and an open popover", () => {
    const { host } = mockHost()
    const el = host.createElement("div", {}) as unknown as TestMasonView.TestMasonView
    host.setAttr(el as never, "hidden", "", undefined)
    host.setProp(el as never, "popoverOpen", true)
    expect(el.style["display"]).toBe("none")
  })
})

describe("<input type=\"hidden\">", () => {
  it("lays out no box while hidden and reappears when the type changes", () => {
    const { host } = mockHost()
    const input = host.createElement("input", {}) as unknown as TestMasonView.TestMasonView
    host.setAttr(input as never, "type", "hidden", undefined)
    expect(input.visibility).toBe("collapse")
    expect(input.style["display"]).toBe("none")

    host.setAttr(input as never, "type", "text", "hidden")
    expect(input.visibility).toBe("visible")
    expect(input.style["display"]).toBe("unset")
  })

  it("stays hidden by the hidden attribute after leaving type=\"hidden\"", () => {
    const { host } = mockHost()
    const input = host.createElement("input", {}) as unknown as TestMasonView.TestMasonView
    host.setAttr(input as never, "hidden", "", undefined)
    host.setAttr(input as never, "type", "hidden", undefined)
    host.setAttr(input as never, "type", "text", "hidden")
    expect(input.style["display"]).toBe("none")
  })

  it("leaves non-input elements with type=\"hidden\" alone", () => {
    const { host } = mockHost()
    const button = host.createElement("button", {}) as unknown as TestMasonView.TestMasonView
    host.setAttr(button as never, "type", "hidden", undefined)
    expect(button.visibility).toBe("visible")
  })
})

describe("mounts", () => {
  it("skips browser-DOM mounts by default while running @effect/ui-nativescript/ mounts", async () => {
    const seen: Array<string> = []
    const DomMount = Mount.make("TestBrowserMount", {}, () =>
      Effect.sync(() => {
        seen.push("dom")
        return Component.noop
      }))
    const NativeMount = Mount.make("@effect/ui-nativescript/TestNativeMount", {}, () =>
      Effect.sync(() => {
        seen.push("native")
        return Component.noop
      }))

    const MountProbe = Html.component({
      name: "MountProbe",
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: {},
      view: (h) =>
        h.div.id("probe").children(
          h.div.id("dom").onMount(DomMount()),
          h.div.id("native").onMount(NativeMount())
        )
    })

    const root = TestMasonView.make("scroll")
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          yield* MasonHost.mountEffect(MountProbe, {}, root, {
            host: { createElement: (tag) => TestMasonView.make(tag) }
          })
          yield* Effect.promise(flush)
          expect(byId(root, "probe")).toBeDefined()
        })
      )
    )
    expect(seen).toEqual(["native"])
  })

  it("supports explicit runsMounts: false and runsMounts: true", () => {
    expect(mockHost({ runsMounts: false }).host.runsMounts).toBe(false)
    expect(mockHost({ runsMounts: true }).host.runsMounts).toBe(true)
  })
})

describe("event dispatch, controlled sync, and extension ordering", () => {
  it("treats boolean disabled=false as enabled", async () => {
    const Msg = UiSchema.TaggedEnum({ Clicked: {} })
    const Comp = Html.component({
      name: "EnabledBtn",
      model: Schema.Struct({ clicks: Schema.Number }),
      message: Msg
    }).make({
      init: () => ({ clicks: 0 }),
      update: { Clicked: ($) => $.evolve({ clicks: (n) => n + 1 }) },
      view: (h) => h.button.id("btn").on("click", Msg.Clicked()).children("Go")
    })

    const root = TestMasonView.make("scroll")
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const mounted = yield* MasonHost.mountEffect(Comp, {}, root, {
            host: { createElement: (tag) => TestMasonView.make(tag) }
          })
          const btn = byId(root, "btn")
          btn["disabled"] = false
          btn.emit("click")
          yield* Effect.promise(flush)
          expect(mounted.model()?.clicks).toBe(1)
        })
      )
    )
  })

  it("lets a submit button click handler conditionally preventDefault", async () => {
    const Msg = UiSchema.TaggedEnum({
      Clicked: {},
      Submitted: {}
    })
    const Comp = Html.component({
      name: "ConditionalSubmit",
      model: Schema.Struct({ allow: Schema.Boolean, clicks: Schema.Number, submits: Schema.Number }),
      message: Msg
    }).make({
      init: () => ({ allow: false, clicks: 0, submits: 0 }),
      update: {
        Clicked: ($) => $.evolve({ clicks: (n) => n + 1 }),
        Submitted: ($) => $.evolve({ submits: (n) => n + 1 })
      },
      view: (h, model) =>
        h.form.on("submit", Msg.Submitted()).children(
          h.button
            .id("btn")
            .attr("type", "submit")
            .on("click", () => (model.allow ? undefined : Msg.Clicked()), { preventDefault: true })
            .children("Send")
        )
    })

    const root = TestMasonView.make("scroll")
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const mounted = yield* MasonHost.mountEffect(Comp, {}, root, {
            host: { createElement: (tag) => TestMasonView.make(tag) }
          })
          const btn = byId(root, "btn")
          // Handler returns a message with preventDefault: true -> click handled, submit prevented.
          btn.emit("click", {})
          yield* Effect.promise(flush)
          expect(mounted.model()).toEqual({ allow: false, clicks: 1, submits: 0 })
        })
      )
    )
  })

  it("calls childrenChanged after detaching the removed node", () => {
    const counts: Array<number> = []
    const ext: MasonHost.Extension = {
      make: (host) => ({
        childrenChanged(parent) {
          counts.push(host.childrenOf(parent).length)
        }
      })
    }
    const { host } = mockHost({ extensions: [ext] })
    const parent = host.createElement("div", {})
    const child = host.createElement("span", {})
    host.insertBefore(parent, child, undefined)
    host.remove(child)
    expect(counts).toEqual([0])
  })
})

describe("media queries", () => {
  it("understands Level 4 range syntax and rem on a 390 DIP phone", () => {
    const mq = makeNativeMediaQueries()
    expect(mq.matches("(width < 48rem)")).toBe(true)
    expect(mq.matches("(min-width: 48rem)")).toBe(false)
  })
})

describe("<a href> navigation", { concurrent: false }, () => {
  const Routes = Route.union({
    Home: Route.make("/"),
    About: Route.make("/about")
  })

  const Msg = UiSchema.TaggedEnum({
    RouteChanged: { route: Routes },
    LoggedClick: {},
    ClickedHash: {}
  })

  const App = Html.component({
    name: "Links",
    model: Schema.Struct({ route: Routes, clicks: Schema.Number }),
    message: Msg
  }).make({
    init: () => ({ route: Routes.Home({}), clicks: 0 }),
    subscriptions: ($) => [
      Router.subscription(Routes, $.model.route, (route: typeof Routes.Type) => Msg.RouteChanged({ route }))
    ],
    update: {
      RouteChanged: ($, { route }) => $.evolve({ route }),
      LoggedClick: ($) => $.evolve({ clicks: (c) => c + 1 }),
      ClickedHash: ($) => $.evolve({ clicks: (c) => c + 10 })
    },
    view: (h) =>
      h.nav.children(
        h.a.id("about").attr("href", "/about").children("About"),
        h.a.id("logged").attr("href", "/about").on("click", Msg.LoggedClick()).children("Log + go"),
        h.a
          .id("hash")
          .attr("href", "/about")
          .on("click", Msg.ClickedHash(), { preventDefault: "always" })
          .children("Prevented"),
        h.a.id("external").attr("href", "https://effect.website").children("External")
      )
  })

  const run = (
    act: (root: TestMasonView.TestMasonView) => void,
    check: (model: { route: { _tag: string }; clicks: number }) => void
  ) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const root = TestMasonView.make("scroll")
          const mounted = yield* MasonHost.mountEffect(App, {}, root, {
            host: { createElement: (tag) => TestMasonView.make(tag) }
          })
          act(root)
          yield* Effect.promise(flush)
          check(mounted.model() as never)
        })
      ).pipe(Effect.provide(Router.memory({ routes: Routes, url: "/" }))) as Effect.Effect<void>
    )

  it("navigates the Router for a plain link", () =>
    run(
      (root) => byId(root, "about").emit("click"),
      (model) => expect(model.route._tag).toBe("About")
    ))

  it("runs a link click handler and still navigates", () =>
    run(
      (root) => byId(root, "logged").emit("click"),
      (model) => {
        expect(model.clicks).toBe(1)
        expect(model.route._tag).toBe("About")
      }
    ))

  it("does not navigate when the click handler always prevents default", () =>
    run(
      (root) => byId(root, "hash").emit("click"),
      (model) => {
        expect(model.clicks).toBe(10)
        expect(model.route._tag).toBe("Home")
      }
    ))

  it("opens absolute URLs with the system handler", () =>
    run(
      (root) => byId(root, "external").emit("click"),
      (model) => {
        expect(openUrl).toHaveBeenCalledWith("https://effect.website")
        expect(model.route._tag).toBe("Home")
      }
    ))

  it("prefers an onNavigate host option", () => {
    const seen: Array<string> = []
    const { host } = mockHost({ onNavigate: (href) => (seen.push(href), true) })
    const a = host.createElement("a", {}) as unknown as TestMasonView.TestMasonView
    host.setAttr(a as never, "href", "/settings", undefined)
    a.emit("click")
    return flush().then(() => expect(seen).toEqual(["/settings"]))
  })
})

describe("asset URLs", () => {
  it("resolves src through resolveUrl", () => {
    const { host } = mockHost({
      resolveUrl: (u) => (u.startsWith("/") ? `http://localhost:5173${u}` : u)
    })
    const img = host.createElement("img", {}) as unknown as TestMasonView.TestMasonView
    host.setAttr(img as never, "src", "/favicon.png", undefined)
    expect(img["src"]).toBe("http://localhost:5173/favicon.png")
  })

  it("resolves relative and root-relative src / poster against assetBaseUrl", () => {
    const { host } = mockHost({ assetBaseUrl: "~/assets/" })
    const img = host.createElement("img", {}) as unknown as TestMasonView.TestMasonView
    host.setAttr(img as never, "src", "/photo.jpg", undefined)
    expect(img["src"]).toBe("~/assets/photo.jpg")
    host.setAttr(img as never, "src", "thumbs/a.jpg", undefined)
    expect(img["src"]).toBe("~/assets/thumbs/a.jpg")
    host.setAttr(img as never, "src", "https://cdn.example.com/a.jpg", undefined)
    expect(img["src"]).toBe("https://cdn.example.com/a.jpg")
    const video = host.createElement("video", {}) as unknown as TestMasonView.TestMasonView
    host.setAttr(video as never, "poster", "/thumb.jpg", undefined)
    expect(video["poster"]).toBe("~/assets/thumb.jpg")
  })
})

describe("accessibility", () => {
  it("exposes buttons with their label, test id and role", () => {
    const { host } = mockHost()
    const button = host.createElement("button", {}) as unknown as TestMasonView.TestMasonView
    host.setAttr(button as never, "aria-label", "Save Workout", undefined)
    host.setAttr(button as never, "data-testid", "save-btn", undefined)
    expect(button["accessible"]).toBe(true)
    expect(button["accessibilityRole"]).toBe("button")
    expect(button["accessibilityLabel"]).toBe("Save Workout")
    expect(button["testID"]).toBe("save-btn")
  })

  it("labels a button without aria-label from its text", () => {
    const { host } = mockHost()
    const button = host.createElement("button", {})
    host.insertBefore(button, host.createText("Save (0)"), undefined)
    host.commit?.()
    expect((button as unknown as TestMasonView.TestMasonView)["accessibilityLabel"]).toBe("Save (0)")
  })

  it("maps ARIA roles to native roles", () => {
    const { host } = mockHost()
    const div = host.createElement("div", {}) as unknown as TestMasonView.TestMasonView
    host.setAttr(div as never, "role", "checkbox", undefined)
    expect(div["accessibilityRole"]).toBe("checkbox")
    expect(div["accessible"]).toBe(true)
  })
})

describe("controlled text inputs", () => {
  const Msg = UiSchema.TaggedEnum({
    PasswordChanged: { value: Schema.String },
    Submitted: {}
  })

  const SignIn = Html.component({
    name: "SignIn",
    model: Schema.Struct({ password: Schema.String, submitted: Schema.String }),
    message: Msg
  }).make({
    init: () => ({ password: "", submitted: "" }),
    update: {
      PasswordChanged: ($, { value }) => $.evolve({ password: value }),
      Submitted: ($) => $.evolve({ submitted: () => `length=${$.model.password.length}` })
    },
    view: (h, model) =>
      h.form.on("submit", Msg.Submitted(), { preventDefault: true }).children(
        h.input
          .id("pw")
          .attrs({ type: "password", name: "password" })
          .prop("value", model.password)
          .on("input", (e) => Msg.PasswordChanged({ value: e.value })),
        h.input.id("email").attrs({ type: "email", name: "email" }),
        h.button.id("go").attr("type", "submit").children("Sign In")
      )
  })

  const mountSignIn = (act: (root: TestMasonView.TestMasonView) => void) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const root = TestMasonView.make("scroll")
          const mounted = yield* MasonHost.mountEffect(SignIn, {}, root, {
            host: { createElement: (tag) => TestMasonView.make(tag) }
          })
          act(root)
          yield* Effect.promise(flush)
          return mounted.model()
        })
      )
    )

  it("reports an edit the control never announced before the form submits", async () => {
    const model = await mountSignIn((root) => {
      byId(root, "pw").value = "secret123"
      byId(root, "go").emit("click")
    })
    expect(model).toEqual({ password: "secret123", submitted: "length=9" })
  })

  it("treats a newline in a single-line input as Return: strips it and submits", async () => {
    const model = await mountSignIn((root) => {
      const pw = byId(root, "pw")
      pw.value = "abc\n"
      pw.emit("input", { value: "abc\n" })
    })
    expect(model).toEqual({ password: "abc", submitted: "length=3" })
  })
})

describe("element registry", () => {
  it("maps ul / ol to block elements rather than MasonKit native lists", () => {
    const registry = getDefaultElementRegistry()
    expect(registry["ul"]).not.toBe(Ul)
    expect(registry["ol"]).not.toBe(Ol)
    expect(registry["ul"]).not.toBe(registry["ol"])
  })
})

describe("<select>", { concurrent: false }, () => {
  const Msg = UiSchema.TaggedEnum({ RestChanged: { value: Schema.String } })

  const Picker = Html.component({
    name: "Picker",
    model: Schema.Struct({ rest: Schema.String }),
    message: Msg
  }).make({
    init: () => ({ rest: "90" }),
    update: { RestChanged: ($, { value }) => $.evolve({ rest: value }) },
    view: (h, model) =>
      h.select
        .id("rest")
        .value(model.rest)
        .on("change", (e) => Msg.RestChanged({ value: e.value }))
        .children(
          h.option.attr("value", "60").children("1m 00s"),
          h.option.attr("value", "90").children("1m 30s"),
          h.option.attr("value", "120").children("2m 00s")
        )
  })

  const labelOf = (select: TestMasonView.TestMasonView): string =>
    String(((select.nativeChildren[0] as TestMasonView.TestMasonView).nativeChildren[0] as { data: string }).data)

  it("shows the selected option, keeps options out of the native tree, and reports a picked option", async () => {
    action.mockResolvedValueOnce("2m 00s")
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const root = TestMasonView.make("scroll")
          const mounted = yield* MasonHost.mountEffect(Picker, {}, root, {
            host: { createElement: (tag) => TestMasonView.make(tag) }
          })
          const select = byId(root, "rest")
          expect(select.nativeChildren).toHaveLength(1)
          expect(labelOf(select)).toBe("1m 30s \u25BE")
          expect(select["accessibilityLabel"]).toBe("1m 30s")

          select.emit("click")
          yield* Effect.promise(flush)

          expect(action).toHaveBeenCalledWith(expect.objectContaining({ actions: ["1m 00s", "1m 30s", "2m 00s"] }))
          expect(mounted.model()).toEqual({ rest: "120" })
          expect(labelOf(select)).toBe("2m 00s \u25BE")
        })
      )
    )
  })
})
