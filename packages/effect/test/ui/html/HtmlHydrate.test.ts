// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Logger, Option, Redacted, Schema, SchemaGetter, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Feature, MessageLog, Query, UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import * as BrowserHost from "effect/ui/html/BrowserHost"
import * as HtmlHydrate from "effect/ui/html/HtmlHydrate"
import { Story } from "effect/ui/testing"
import * as v8 from "node:v8"
import * as vm from "node:vm"

const tick = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

const container = (html: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const app = document.createElement("div")
      app.innerHTML = html
      document.body.appendChild(app)
      return app
    }),
    (app) => Effect.sync(() => app.remove())
  )

const comments = (node: Node): number => {
  const walker = document.createTreeWalker(node, 128)
  let count = 0
  while (walker.nextNode() !== null) count++
  return count
}

const Bumped = UiSchema.TaggedEnum({ Bumped: {} })

const RowMessage = UiSchema.TaggedEnum({ Clicked: {} })
const Row = Html.component({
  name: "Row",
  props: Schema.Struct({ label: Schema.String }),
  model: Schema.Number,
  message: RowMessage
}).make({
  init: () => 0,
  update: ($) => $.model + 1,
  view: (h, clicks) =>
    h.li(
      h.button.on("click", RowMessage.Clicked()).children(h.props.label),
      h.span(`${clicks} clicked`),
      h.em(`row ${h.props.label}`)
    )
})

const List = Html.component({
  name: "List",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div(
      h.h1("rows"),
      h.ul(...["A", "B", "C"].map((label) => Row(h, { key: label, props: { label } }))),
      "tail ",
      "text"
    )
})

const sameElements = (app: Element, server: ReadonlyArray<Element>) => {
  const now = [...app.querySelectorAll("*")]
  assert.strictEqual(now.length, server.length)
  now.forEach((node, index) =>
    assert.strictEqual(
      node,
      server[index],
      `element ${index}, ${node.outerHTML}`
    )
  )
}

const texts = (app: Element, selector: string) => [...app.querySelectorAll(selector)].map((node) => node.textContent)

let serving = false
let lateGate: Effect.Effect<void> = Effect.void
const LateLabel = Schema.String.pipe(Schema.decode({
  decode: SchemaGetter.transformEffect((label: string) =>
    Effect.andThen(Effect.suspend(() => lateGate), Effect.succeed(label))
  ),
  encode: SchemaGetter.passthrough()
}))

const Late = Html.component({
  name: "Late",
  model: LateLabel,
  message: Schema.Never
}).make({
  init: () => "late",
  update: ($) => $.model,
  view: (h) => serving ? h.p.class("server").children("extra") : h.p()
})

const LateHolder = Html.component({
  name: "LateHolder",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.div(Late(h, { key: "l" }), h.i("after"))
})

const renderLate = Effect.fnUntraced(function*<A, E>(
  render: Effect.Effect<A, E>
) {
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      serving = false
      lateGate = Effect.void
    })
  )
  serving = true
  const rendered = yield* render
  serving = false
  const latch = yield* Deferred.make<void>()
  lateGate = Deferred.await(latch)
  return [rendered, Deferred.succeed(latch, undefined)] as const
})

// Like `@ui-sdk/web`'s parts, once on connect: it marks itself, wraps its
// children in a button when it has no element child, binds its buttons and
// adds an element of its own.
class XTab extends HTMLElement {
  connectedCallback() {
    this.setAttribute("data-bound", "")
    if (this.firstElementChild === null) {
      const button = document.createElement("button")
      button.append(...this.childNodes)
      this.append(button)
    }
    for (const button of this.querySelectorAll(":scope > button")) {
      button.setAttribute("role", "tab")
      button.setAttribute("tabindex", "-1")
      button.addEventListener(
        "click",
        () => button.setAttribute("aria-selected", "true")
      )
    }
    this.append(document.createElement("i"))
  }
}
const Tab = Html.customElement({ tag: "x-tab" })

const Word = Html.component({
  name: "Word",
  props: Schema.Struct({ word: Schema.String }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.text(h.props.word)
})

const LateWord = Html.component({
  name: "LateWord",
  model: LateLabel,
  message: Schema.Never
}).make({
  init: () => "late",
  update: ($) => $.model,
  view: (h) => h.text("late word")
})

const Tabs = Html.component({
  name: "Tabs",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div(
      Tab(h).children(
        h.button.attr("tabindex", "0").children("now"),
        Word(h, { key: "a", props: { word: "after" } })
      ),
      Tab(h).children("wrapped"),
      Tab(h).children(Word(h, { key: "b", props: { word: "word" } })),
      Tab(h).children(LateWord(h, { key: "c" })),
      h.p("outside")
    )
})

const submitted = (form: Element): boolean =>
  form.dispatchEvent(
    new Event("submit", { bubbles: true, cancelable: true })
  )

const Search = Html.component({
  name: "Search",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.form.attr("method", "dialog").children(h.input.attr("name", "q"))
})

const LateForm = Html.component({
  name: "LateForm",
  model: LateLabel,
  message: Schema.Never
}).make({
  init: () => "late",
  update: ($) => $.model,
  view: (h) => h.form.attr("method", "dialog").children(h.input.attr("name", "q"))
})

const LateFormHolder = Html.component({
  name: "LateFormHolder",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.div(LateForm(h, { key: "f" }))
})

let layerGate: Effect.Effect<void> = Effect.void
const Gated = Component.provide(
  Html.component({
    name: "Gated",
    model: Schema.Null,
    message: Schema.Never
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => h.form.attr("method", "dialog").children(h.input.attr("name", "q"))
  }),
  Layer.effectDiscard(Effect.suspend(() => layerGate))
)

describe("HtmlHydrate", () => {
  it.effect("adopts the fallback the server showed for a child that failed to start", () =>
    Effect.gen(function*() {
      const Boom = Html.component({
        name: "Boom",
        model: Schema.Null,
        message: Schema.Never
      })
        .make({
          init: () => {
            throw new Error("boom")
          },
          update: ($) => $.model,
          view: (h) => h.p("never")
        })
      const Holder = Html.component({
        name: "Holder",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) =>
          h.div(
            Boom(h, { key: "b", fallback: () => h.span("boom fallback") }),
            h.i("after")
          )
      })
      const rendered = yield* HtmlServer.renderToHtml(Holder, {})
      const app = yield* container(rendered.html)
      const server = [...app.querySelectorAll("*")]
      assert.deepStrictEqual(server.map((node) => node.localName), [
        "div",
        "span",
        "i"
      ])
      yield* HtmlHydrate.hydrateEffect(Holder, {}, app, rendered.state)
      sameElements(app, server)
      assert.strictEqual(app.textContent, "boom fallbackafter")
    }).pipe(Effect.scoped))

  it.effect("shows the fallback the server shipped for a Layer-backed child until the Layer is ready here", () =>
    Effect.gen(function*() {
      class Panel extends Feature.Service<Panel>()("Panel", {
        props: Schema.Struct({}),
        events: Schema.Never
      }) {}
      const PanelLive = Html.component({
        name: "PanelLive",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.p("panel")
      })
      const gate = yield* Deferred.make<void>()
      const Shell = Component.provide(
        Html.component({
          name: "Shell",
          model: Schema.Number,
          message: Bumped
        }).make({
          init: () => 0,
          update: ($) => $.model + 1,
          view: (h, count) =>
            h.div(
              h.button.on("click", Bumped.Bumped()).children(String(count)),
              Panel.render(h, {
                key: "p",
                props: {},
                fallback: () => h.p("loading")
              }),
              h.i("after")
            )
        }),
        Layer.merge(
          Panel.toLayer(PanelLive),
          Layer.effectDiscard(Deferred.await(gate))
        ),
        { server: false }
      )
      const rendered = yield* HtmlServer.renderToHtml(Shell, {})
      assert.include(rendered.html, "<p>loading</p>")
      assert.deepStrictEqual(rendered.state["~deferred"], ["/Shell"])
      const app = yield* container(rendered.html)
      const server = [...app.querySelectorAll("*")]
      yield* HtmlHydrate.hydrateEffect(Shell, {}, app, rendered.state)
      sameElements(app, server)
      assert.strictEqual(app.textContent, "0loadingafter")
      yield* Deferred.succeed(gate, undefined)
      yield* tick
      assert.strictEqual(app.textContent, "0panelafter")
      const [div, button, loading, after] = server as Array<HTMLElement>
      assert.notStrictEqual(app.querySelector("p"), loading)
      assert.deepStrictEqual(
        [...app.querySelectorAll("*")].filter((node) => node.localName !== "p"),
        [
          div,
          button,
          after
        ]
      )
      button!.click()
      yield* tick
      assert.strictEqual(app.textContent, "1panelafter")
    }).pipe(Effect.scoped))

  it.effect("decodes the shipped Model through the component's Schema", () =>
    Effect.gen(function*() {
      const Picked = Html.component({
        name: "Picked",
        model: Schema.Struct({
          pick: Schema.Option(Schema.String),
          at: Schema.Date
        }),
        message: Schema.Never
      }).make({
        init: () => ({ pick: Option.some("server"), at: new Date(0) }),
        update: ($) => $.model,
        view: (h, model) =>
          h.p(
            Option.getOrElse(model.pick, () => "none"),
            " ",
            String(model.at.getTime())
          )
      })
      const rendered = yield* HtmlServer.renderToHtml(Picked, {})
      const encoded = rendered.state["/Picked"] as {
        pick: unknown
        at: unknown
      }
      assert.strictEqual(typeof encoded.at, "string")
      const app = yield* container(rendered.html)
      const server = [...app.querySelectorAll("*")]
      const root = yield* HtmlHydrate.hydrateEffect(
        Picked,
        {},
        app,
        rendered.state
      )
      sameElements(app, server)
      const model = root.model()!
      assert.isTrue(Option.isOption(model.pick))
      assert.isTrue(model.at instanceof Date)
      assert.strictEqual(app.textContent, "server 0")
    }).pipe(Effect.scoped))

  it.effect("adopts a preloaded lazy child and restores its saved model", () =>
    Effect.gen(function*() {
      const Page = Html.component({
        name: "Page",
        model: Schema.Date,
        message: Schema.Never
      }).make({
        init: () => new Date(0),
        update: ($) => $.model,
        view: (h, at) => h.p(String(at.getTime()))
      })
      const LazyPage = Component.lazy("LazyPage", () => Promise.resolve(Page))
      const App = Html.component({
        name: "App",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.div(LazyPage(h, { key: "p" }))
      })
      const rendered = yield* HtmlServer.renderToHtml(App, {})
      yield* Effect.promise(() => LazyPage.preload())
      const app = yield* container(rendered.html)
      const server = [...app.querySelectorAll("*")]
      yield* HtmlHydrate.hydrateEffect(App, {}, app, {
        ...rendered.state,
        "/App/LazyPage[p]": "1970-01-01T00:00:01.000Z"
      })
      sameElements(app, server)
      assert.strictEqual(app.textContent, "1000")
    }).pipe(Effect.scoped))

  describe("a served lazy child", () => {
    let decodeGate: Effect.Effect<void> = Effect.void
    // The client's init differs, so only the restored Model renders the server's text.
    let initial = 0
    const Page = Html.component({
      name: "Page",
      model: Schema.Date.pipe(Schema.decode({
        decode: SchemaGetter.transformEffect((at: Date) =>
          Effect.andThen(Effect.suspend(() => decodeGate), Effect.succeed(at))
        ),
        encode: SchemaGetter.passthrough()
      })),
      message: Schema.Never
    }).make({
      init: () => new Date(initial),
      update: ($) => $.model,
      view: (h, at) => h.text("Settings" + at.getTime())
    })
    const app = (load: () => Promise<typeof Page>) => {
      const LazyPage = Component.lazy("LazyPage", load)
      return Html.component({
        name: "App",
        model: Schema.Number,
        message: Bumped
      }).make({
        init: () => 0,
        update: ($) => $.model + 1,
        view: (h, count) =>
          h.div(
            h.button.on("click", Bumped.Bumped()).children(String(count)),
            LazyPage(h, {
              key: "p",
              fallback: (result) => h.p(result._tag === "Failure" ? "Failed" : "Loading…")
            })
          )
      })
    }
    const served = HtmlServer.renderToHtml(
      app(() => Promise.resolve(Page)),
      {}
    )

    it.effect("keeps its nodes while its module loads and its state decodes, then adopts them", () =>
      Effect.gen(function*() {
        const rendered = yield* served
        let release!: () => void
        const loaded = new Promise<void>((resolve) => release = resolve)
        const decoding = yield* Deferred.make<void>()
        decodeGate = Deferred.await(decoding)
        initial = 1
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            decodeGate = Effect.void
            initial = 0
          })
        )
        const App = app(() => loaded.then(() => Page))
        const root = yield* container(rendered.html)
        const server = [...root.querySelectorAll("*")]
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()!.textContent !== "Settings0");
        const text = walker.currentNode
        const hydrated = yield* HtmlHydrate.hydrateEffect(
          App,
          {},
          root,
          rendered.state
        )
        let adopted = false
        yield* hydrated.adopted.pipe(
          Effect.tap(() => Effect.sync(() => adopted = true)),
          Effect.forkScoped
        )
        yield* tick
        root.querySelector("button")!.click()
        yield* tick
        assert.strictEqual(root.textContent, "1Settings0")
        release()
        yield* tick
        assert.strictEqual(root.textContent, "1Settings0")
        assert.isFalse(adopted)
        yield* Deferred.succeed(decoding, undefined)
        yield* hydrated.adopted
        sameElements(root, server)
        assert.strictEqual(root.textContent, "1Settings0")
        assert.isTrue(text.isConnected)
      }).pipe(Effect.scoped))

    it.effect("shows the Failure fallback without loading again when its module fails", () =>
      Effect.gen(function*() {
        const rendered = yield* served
        let loads = 0
        const App = app(() => {
          loads++
          return Promise.reject(new Error("offline"))
        })
        const root = yield* container(rendered.html)
        yield* HtmlHydrate.hydrateEffect(App, {}, root, rendered.state)
        yield* tick
        assert.strictEqual(root.textContent, "0Failed")
        assert.strictEqual(loads, 1)
      }).pipe(Effect.scoped))
  })

  it.effect("hydrates two keyed roots in reverse order and preserves their server ids", () =>
    Effect.gen(function*() {
      const Slot = Html.component({
        name: "Slot",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.button.id(h.id("trigger")).children("Open")
      })
      const renderedA = yield* HtmlServer.renderToHtml(Slot, {}, { key: "a" })
      const renderedB = yield* HtmlServer.renderToHtml(Slot, {}, { key: "b" })
      const appA = yield* container(renderedA.html)
      const appB = yield* container(renderedB.html)
      const buttonA = appA.querySelector("button")!
      const buttonB = appB.querySelector("button")!
      const [idA, idB] = [buttonA.id, buttonB.id]
      yield* HtmlHydrate.hydrateEffect(Slot, {}, appB, renderedB.state, {
        head: false
      })
      yield* HtmlHydrate.hydrateEffect(Slot, {}, appA, renderedA.state, {
        head: false
      })
      sameElements(appA, [buttonA])
      sameElements(appB, [buttonB])
      assert.strictEqual(buttonA.id, idA)
      assert.strictEqual(buttonB.id, idB)
      assert.strictEqual(document.getElementById(idA), buttonA)
      assert.strictEqual(document.getElementById(idB), buttonB)
    }).pipe(Effect.scoped))

  it.effect("keeps nodes before a mismatch inside a row, rebuilds the rest of that row, and keeps sibling rows", () =>
    Effect.gen(function*() {
      const rendered = yield* HtmlServer.renderToHtml(List, {})
      const html = rendered.html.replace(
        "<span>0 clicked</span><em>row B",
        "<i>x</i><em>row B"
      )
      assert.notStrictEqual(html, rendered.html)
      const app = yield* container(html)
      const [itemA, itemB, itemC] = [...app.querySelectorAll("li")]
      const bButton = itemB!.querySelector("button")!
      const bEm = itemB!.querySelector("em")!
      yield* HtmlHydrate.hydrateEffect(List, {}, app, {
        ...rendered.state,
        "/List/Row[A]": 1,
        "/List/Row[C]": 3
      })
      assert.deepStrictEqual(texts(app, "li"), [
        "A1 clickedrow A",
        "B0 clickedrow B",
        "C3 clickedrow C"
      ])
      assert.strictEqual(comments(app), 0)
      const [a, b, c] = [...app.querySelectorAll("li")]
      assert.strictEqual(a, itemA)
      assert.strictEqual(b, itemB)
      assert.strictEqual(c, itemC)
      assert.strictEqual(b!.firstElementChild, bButton)
      const nextEm = b!.querySelector("em")
      assert.isNotNull(nextEm)
      assert.notStrictEqual(nextEm, bEm)
      assert.isFalse(bEm.isConnected)
      for (const button of app.querySelectorAll("button")) button.click()
      yield* tick
      assert.deepStrictEqual(texts(app, "span"), [
        "2 clicked",
        "1 clicked",
        "4 clicked"
      ])
    }).pipe(Effect.scoped))

  it.effect("creates a missing SVG child as SVG and leaves a MathML form's submits alone", () =>
    Effect.gen(function*() {
      const Icon = Html.component({
        name: "Icon",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        // Keep the form before the missing title so hydration adopts it.
        view: (h) =>
          h.div(h.el("math", h.form.attr("method", "dialog"), h.el("mn", "2")), h.el("svg", h.el("title", "Chart")))
      })
      const rendered = yield* HtmlServer.renderToHtml(Icon, {})
      const app = yield* container(rendered.html.replace("<title>Chart</title>", ""))
      // The test DOM parses <math> as HTML; supply the MathML nodes a browser would parse.
      const MathML = "http://www.w3.org/1998/Math/MathML"
      const math = document.createElementNS(MathML, "math")
      const form = math.appendChild(document.createElementNS(MathML, "form"))
      form.setAttribute("method", "dialog")
      // A same-named HTML node must be rebuilt in MathML.
      math.appendChild(document.createElement("mn"))
      app.querySelector("math")!.replaceWith(math)
      yield* HtmlHydrate.hydrateEffect(Icon, {}, app, rendered.state)
      assert.strictEqual(app.querySelector("title")!.namespaceURI, "http://www.w3.org/2000/svg")
      assert.strictEqual(app.querySelector("math")!.firstElementChild, form)
      assert.strictEqual(math.querySelector("mn")!.namespaceURI, MathML)
      assert.isTrue(submitted(form))
    }).pipe(Effect.scoped))

  it.effect("replaces a stale element with text inside comment markers while keeping surrounding siblings", () =>
    Effect.gen(function*() {
      const Texty = Html.component({
        name: "Texty",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.text("hello")
      })
      const Holder = Html.component({
        name: "Holder",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.div(h.b("before"), Texty(h, { key: "t" }), h.i("after"))
      })
      const rendered = yield* HtmlServer.renderToHtml(Holder, {})
      assert.include(
        rendered.html,
        "<!--[/Holder/Texty[t]-->hello<!--]/Holder/Texty[t]-->"
      )
      const html = rendered.html.replace("hello", "<s>stale</s>")
      const app = yield* container(html)
      const before = app.querySelector("b")!
      const stale = app.querySelector("s")!
      const after = app.querySelector("i")!
      yield* HtmlHydrate.hydrateEffect(Holder, {}, app, rendered.state)
      assert.strictEqual(
        app.innerHTML,
        "<div><b>before</b>hello<i>after</i></div>"
      )
      assert.strictEqual(comments(app), 0)
      assert.strictEqual(app.querySelector("b"), before)
      assert.strictEqual(app.querySelector("i"), after)
      assert.isFalse(stale.isConnected)
    }).pipe(Effect.scoped))

  it.effect("adopts an element as a mount builds it: stale attributes go, then properties are set, then handlers", () =>
    Effect.gen(function*() {
      customElements.define(
        "x-clicks-when-set",
        class extends HTMLElement {
          set foo(_: number) {
            this.dispatchEvent(new Event("click", { bubbles: true }))
          }
        }
      )
      const Page = Html.component({
        name: "Page",
        model: Schema.Number,
        message: Bumped
      }).make({
        init: () => 0,
        update: ($) => $.model + 1,
        view: (h, clicks) =>
          h.div.prop("className", "note").prop("tabIndex", -1).children(
            h.input.attr("type", "checkbox").prop("checked", false),
            h.el("x-clicks-when-set").prop("foo", 1)
              .on("click", Bumped.Bumped()).children(String(clicks))
          )
      })
      const { html, state } = yield* HtmlServer.renderToHtml(Page, {})
      const app = yield* container(
        html.replace("type=\"checkbox\"", "type=\"checkbox\" hidden")
      )
      yield* HtmlHydrate.hydrateEffect(Page, {}, app, state)
      yield* tick
      assert.strictEqual(
        app.firstElementChild!.outerHTML,
        "<div class=\"note\" tabindex=\"-1\"><input type=\"checkbox\"><x-clicks-when-set>0</x-clicks-when-set></div>"
      )
    }).pipe(Effect.scoped))

  describe("children whose state decodes asynchronously", () => {
    it.effect("drop the server's attributes and children the view doesn't render once they adopt", () =>
      Effect.gen(function*() {
        const [rendered, open] = yield* renderLate(
          HtmlServer.renderToHtml(LateHolder, {})
        )
        assert.include(rendered.html, "<p class=\"server\">extra</p>")
        const app = yield* container(rendered.html)
        const served = app.querySelector("p")
        yield* HtmlHydrate.hydrateEffect(LateHolder, {}, app, rendered.state)
        yield* open
        yield* tick
        assert.strictEqual(app.querySelector("p"), served)
        assert.strictEqual(
          app.innerHTML,
          "<div><p></p><i>after</i></div>"
        )
      }).pipe(Effect.scoped))

    // `gc` comes from Node's V8 flags, unavailable on Bun and Deno.
    it.effect.skipIf(
      process.versions.bun !== undefined || process.versions.deno !== undefined
    )("release a root.adopted wait that is interrupted before they adopt", () =>
      Effect.gen(function*() {
        const [rendered, open] = yield* renderLate(
          HtmlServer.renderToHtml(LateHolder, {})
        )
        const app = yield* container(rendered.html)
        const root = yield* HtmlHydrate.hydrateEffect(
          LateHolder,
          {},
          app,
          rendered.state
        )
        const waiting = yield* Effect.promise(async () => {
          const fiber = Effect.runFork(root.adopted)
          const ref = new WeakRef(fiber)
          await Effect.runPromise(Fiber.interrupt(fiber))
          return ref
        })
        v8.setFlagsFromString("--expose-gc")
        const gc = vm.runInNewContext("gc") as () => void
        yield* tick
        gc()
        assert.isTrue(
          waiting.deref() === undefined,
          "the interrupted fiber is retained"
        )
        yield* open
        yield* root.adopted
      }).pipe(Effect.scoped))
  })

  it.effect("keeps what a defined custom element added to itself and its children", () =>
    Effect.gen(function*() {
      const [rendered, open] = yield* renderLate(
        HtmlServer.renderToHtml(Tabs, {})
      )
      if (customElements.get("x-tab") === undefined) {
        customElements.define("x-tab", XTab)
      }
      const app = yield* container(rendered.html)
      app.querySelector("p")!.setAttribute("data-drift", "")
      const served = [...app.querySelectorAll("button")]
      yield* HtmlHydrate.hydrateEffect(Tabs, {}, app, rendered.state)
      yield* open
      yield* tick
      const tab = (label: string) => `<button role="tab" tabindex="-1">${label}</button>`
      assert.strictEqual(
        app.innerHTML,
        `<div><x-tab data-bound=""><button tabindex="0" role="tab">now</button>after<i></i></x-tab><x-tab data-bound="">${
          tab("wrapped")
        }<i></i></x-tab><x-tab data-bound="">${tab("word")}<i></i></x-tab><x-tab data-bound="">${
          tab("late word")
        }<i></i></x-tab><p>outside</p></div>`
      )
      assert.deepStrictEqual([...app.querySelectorAll("button")], served)
      for (const wrapper of served.slice(1)) {
        wrapper.click()
        assert.strictEqual(wrapper.getAttribute("aria-selected"), "true")
      }
    }).pipe(Effect.scoped))

  it.effect("drops drift in a parsed document, which has no custom elements", () =>
    Effect.gen(function*() {
      const rendered = yield* HtmlServer.renderToHtml(Search, {})
      const parsed = new DOMParser().parseFromString(
        `<div>${rendered.html}</div>`,
        "text/html"
      )
      Object.defineProperty(parsed, "defaultView", { value: null })
      const app = parsed.body.firstElementChild!
      app.querySelector("input")!.setAttribute("data-stale", "")
      yield* HtmlHydrate.hydrateEffect(Search, {}, app, rendered.state)
      assert.strictEqual(
        app.innerHTML,
        "<form method=\"dialog\"><input name=\"q\"></form>"
      )
    }).pipe(Effect.scoped))

  describe("forms", () => {
    it.effect("own an adopted form's submissions, as a built one's", () =>
      Effect.gen(function*() {
        const rendered = yield* HtmlServer.renderToHtml(Search, {})
        const built = yield* container("")
        yield* BrowserHost.mountEffect(Search, {}, built)
        assert.isFalse(submitted(built.querySelector("form")!))
        const app = yield* container(rendered.html)
        const served = app.querySelector("form")!
        yield* HtmlHydrate.hydrateEffect(Search, {}, app, rendered.state)
        assert.strictEqual(app.querySelector("form"), served)
        assert.isFalse(submitted(served))
      }).pipe(Effect.scoped))

    it.effect("leave an instance's form to submit natively while its Layer builds", () =>
      Effect.gen(function*() {
        const rendered = yield* HtmlServer.renderToHtml(Gated, {})
        assert.notInclude(rendered.state["~deferred"] ?? [], "/Gated")
        const latch = yield* Deferred.make<void>()
        layerGate = Deferred.await(latch)
        const app = yield* container(rendered.html)
        const served = app.querySelector("form")!
        const root = yield* HtmlHydrate.hydrateEffect(
          Gated,
          {},
          app,
          rendered.state
        )
        yield* tick
        assert.isTrue(submitted(served))
        yield* Deferred.succeed(latch, undefined)
        yield* root.adopted
        assert.strictEqual(app.querySelector("form"), served)
        assert.isFalse(submitted(served))
      }).pipe(
        Effect.ensuring(Effect.sync(() => layerGate = Effect.void)),
        Effect.scoped
      ))

    it.effect("leave a rebuilt form to submit natively while its Layer builds", () =>
      Effect.gen(function*() {
        const rendered = yield* HtmlServer.renderToHtml(Gated, {})
        const latch = yield* Deferred.make<void>()
        layerGate = Deferred.await(latch)
        const app = yield* container(
          rendered.html.replaceAll("<form", "<section").replaceAll(
            "</form>",
            "</section>"
          )
        )
        const root = yield* HtmlHydrate.hydrateEffect(
          Gated,
          {},
          app,
          rendered.state
        )
        yield* tick
        const built = app.querySelector("form")!
        assert.isNull(app.querySelector("section"))
        assert.isTrue(submitted(built))
        yield* Deferred.succeed(latch, undefined)
        yield* root.adopted
        assert.strictEqual(app.querySelector("form"), built)
        assert.isFalse(submitted(built))
      }).pipe(
        Effect.ensuring(Effect.sync(() => layerGate = Effect.void)),
        Effect.scoped
      ))

    it.effect("leave a held child's form to submit natively until it adopts", () =>
      Effect.gen(function*() {
        const [rendered, open] = yield* renderLate(
          HtmlServer.renderToHtml(LateFormHolder, {})
        )
        const app = yield* container(rendered.html)
        const served = app.querySelector("form")!
        const root = yield* HtmlHydrate.hydrateEffect(
          LateFormHolder,
          {},
          app,
          rendered.state
        )
        yield* tick
        assert.isTrue(submitted(served))
        yield* open
        yield* root.adopted
        assert.strictEqual(app.querySelector("form"), served)
        assert.isFalse(submitted(served))
      }).pipe(Effect.scoped))

    const UncontrolledMsg = UiSchema.TaggedEnum({
      Input: { field: Schema.String, value: Schema.String },
      Change: { field: Schema.String, value: Schema.String }
    })

    const named = <A extends HTMLElement>(app: Element, name: string) => app.querySelector<A>(`[name="${name}"]`)!

    for (const delayed of [false, true]) {
      it.effect(`reports pre-hydration edits to uncontrolled fields once (${delayed ? "Layer-backed" : "immediate"})`, () =>
        Effect.gen(function*() {
          const seen: Array<string> = []
          let served = true
          const Fields = Html.component({
            name: "UncontrolledForm",
            model: Schema.Null,
            message: UncontrolledMsg
          }).make({
            init: () => null,
            update: ($, message) => {
              seen.push(`${message._tag} ${message.field}=${message.value}`)
              return $.model
            },
            view: (h) => {
              const input = (name: string) =>
                h.input.attr("name", name).on("input", ({ value }) => UncontrolledMsg.Input({ field: name, value }))
              const prefilled = (name: string) => served ? input(name).attr("value", "draft") : input(name)
              return h.form(
                input("q"),
                prefilled("cleared"),
                prefilled("untouched"),
                h.input.attrs({ type: "checkbox", name: "agree" }).on(
                  "change",
                  ({ checked }) => UncontrolledMsg.Change({ field: "agree", value: String(checked) })
                ),
                h.el("textarea").attr("name", "note").on(
                  "input",
                  (payload) =>
                    UncontrolledMsg.Input({ field: "note", value: (payload as { readonly value: string }).value })
                ).children("memo"),
                h.select.attr("name", "pick").on(
                  "change",
                  ({ value }) => UncontrolledMsg.Change({ field: "pick", value })
                ).children(
                  h.option.attr("value", "").children("None"),
                  h.option.attrs({ value: "b", selected: "" }).children("B")
                )
              )
            }
          })
          const Form = delayed
            ? Component.provide(Fields, Layer.effectDiscard(Effect.suspend(() => layerGate)))
            : Fields
          const rendered = yield* HtmlServer.renderToHtml(Form, {})
          served = false
          const latch = yield* Deferred.make<void>()
          if (delayed) layerGate = Deferred.await(latch)
          const app = yield* container(rendered.html)
          // Exercise edits made while the Layer is pending.
          const editLater = () => {
            named<HTMLInputElement>(app, "agree").checked = true
            named<HTMLTextAreaElement>(app, "note").value = ""
            named<HTMLSelectElement>(app, "pick").value = ""
          }
          named<HTMLInputElement>(app, "q").value = "shoes"
          named<HTMLInputElement>(app, "cleared").value = ""
          if (!delayed) editLater()

          const root = yield* HtmlHydrate.hydrateEffect(Form, {}, app, rendered.state)
          yield* tick
          if (delayed) {
            assert.deepStrictEqual(seen, [])
            editLater()
          }
          yield* Deferred.succeed(latch, undefined)
          yield* root.adopted
          yield* tick

          assert.deepStrictEqual(
            [
              named<HTMLInputElement>(app, "q").value,
              named<HTMLInputElement>(app, "cleared").value,
              named<HTMLInputElement>(app, "agree").checked,
              named<HTMLTextAreaElement>(app, "note").value,
              named<HTMLSelectElement>(app, "pick").value
            ],
            ["shoes", "", true, "", ""]
          )
          assert.deepStrictEqual(seen, [
            "Input q=shoes",
            "Input cleared=",
            "Change agree=true",
            "Input note=",
            "Change pick="
          ])
        }).pipe(
          Effect.ensuring(Effect.sync(() => layerGate = Effect.void)),
          Effect.scoped
        ))
    }

    it.effect("replays a Layer-backed child's edits to a live parent handler only if it missed them", () =>
      Effect.gen(function*() {
        const seen: Array<string> = []
        const GatedFields = Component.provide(
          Html.component({
            name: "GatedFields",
            model: Schema.Null,
            message: Schema.Never
          }).make({
            init: () => null,
            update: ($) => $.model,
            view: (h) => h.fieldset(h.input.attr("name", "early"), h.input.attr("name", "live"))
          }),
          Layer.effectDiscard(Effect.suspend(() => layerGate))
        )
        const Parent = Html.component({
          name: "ParentForm",
          model: Schema.Struct({ q: Schema.String }),
          message: UncontrolledMsg
        }).make({
          init: () => ({ q: "" }),
          update: (_, message) => {
            seen.push(message.value)
            return { q: message.value }
          },
          view: (h) =>
            h.el("form").on(
              "input",
              (payload) => UncontrolledMsg.Input({ field: "q", value: (payload as { readonly value: string }).value })
            ).children(GatedFields(h, { key: "fields" }))
        })
        const rendered = yield* HtmlServer.renderToHtml(Parent, {})
        const latch = yield* Deferred.make<void>()
        layerGate = Deferred.await(latch)
        const app = yield* container(rendered.html)
        named<HTMLInputElement>(app, "early").value = "shoes"

        const root = yield* HtmlHydrate.hydrateEffect(Parent, {}, app, rendered.state)
        yield* tick
        const live = named<HTMLInputElement>(app, "live")
        live.value = "socks"
        live.dispatchEvent(new Event("input", { bubbles: true }))
        yield* tick
        assert.deepStrictEqual(seen, ["socks"])

        yield* Deferred.succeed(latch, undefined)
        yield* root.adopted
        yield* tick

        assert.strictEqual(named<HTMLInputElement>(app, "early").value, "shoes")
        assert.deepStrictEqual(root.model(), { q: "shoes" })
        assert.deepStrictEqual(seen, ["socks", "shoes"])
      }).pipe(
        Effect.ensuring(Effect.sync(() => layerGate = Effect.void)),
        Effect.scoped
      ))

    it.effect("reports an edit to a field the view leaves unbound while its Layer waits", () =>
      Effect.gen(function*() {
        const seen: Array<string> = []
        const Fields = Component.provide(
          Html.component({
            name: "UnboundFields",
            props: Schema.Struct({ bound: Schema.Boolean }),
            model: Schema.Null,
            message: Schema.String
          }).make({
            init: () => null,
            update: ($, message) => {
              seen.push(message)
              return $.model
            },
            view: (h) => {
              const field = (name: string) => h.input.attr("name", name).on("input", ({ value }) => `${name}=${value}`)
              const released = (name: string) => h.props.bound ? field(name).value("server") : field(name)
              return h.form(released("released"), released("untouched"), field("unset").prop("value", undefined))
            }
          }),
          Layer.effectDiscard(Effect.suspend(() => layerGate))
        )
        const rendered = yield* HtmlServer.renderToHtml(Fields, { bound: true })
        const latch = yield* Deferred.make<void>()
        layerGate = Deferred.await(latch)
        const app = yield* container(rendered.html)
        const root = yield* HtmlHydrate.hydrateEffect(Fields, { bound: true }, app, rendered.state)
        root.setProps({ bound: false })
        yield* tick
        named<HTMLInputElement>(app, "released").value = "typed"
        named<HTMLInputElement>(app, "unset").value = "typed"

        yield* Deferred.succeed(latch, undefined)
        yield* root.adopted
        yield* tick

        assert.deepStrictEqual(seen, ["released=typed", "unset=typed"])
      }).pipe(
        Effect.ensuring(Effect.sync(() => layerGate = Effect.void)),
        Effect.scoped
      ))

    it.effect("reports a live select's pre-hydration selection once when its bound options wait for a Layer", () =>
      Effect.gen(function*() {
        const seen: Array<string> = []
        const Options = Component.provide(
          Html.component({
            name: "GatedOptions",
            model: Schema.Null,
            message: Schema.Never
          }).make({
            init: () => null,
            update: ($) => $.model,
            view: (h) =>
              h.el("optgroup").attr("label", "Letters").children(
                h.option.attr("value", "a").prop("selected", true).children("A"),
                h.option.attr("value", "b").prop("selected", false).children("B")
              )
          }),
          Layer.effectDiscard(Effect.suspend(() => layerGate))
        )
        const Picker = Html.component({
          name: "Picker",
          model: Schema.Null,
          message: Schema.String
        }).make({
          init: () => null,
          update: ($, message) => {
            seen.push(message)
            return $.model
          },
          view: (h) =>
            h.select.attr("name", "pick").on("change", ({ value }) => value).children(Options(h, { key: "options" }))
        })
        const rendered = yield* HtmlServer.renderToHtml(Picker, {})
        const latch = yield* Deferred.make<void>()
        layerGate = Deferred.await(latch)
        const app = yield* container(rendered.html)
        const select = named<HTMLSelectElement>(app, "pick")
        select.value = "b"

        const root = yield* HtmlHydrate.hydrateEffect(Picker, {}, app, rendered.state)
        yield* tick
        assert.deepStrictEqual(seen, [])
        yield* Deferred.succeed(latch, undefined)
        yield* root.adopted
        yield* tick
        assert.deepStrictEqual(seen, ["b"])
        // The options are bound again, so the selection the model didn't follow is restored.
        assert.strictEqual(select.value, "a")
      }).pipe(
        Effect.ensuring(Effect.sync(() => layerGate = Effect.void)),
        Effect.scoped
      ))

    it.effect("doesn't replay a select edit its live handler got while another options Layer still waits", () =>
      Effect.gen(function*() {
        const seen: Array<string> = []
        const gates = [yield* Deferred.make<void>(), yield* Deferred.make<void>()] as const
        let gated = false
        const group = (value: string, gate: Deferred.Deferred<void>) =>
          Component.provide(
            Html.component({ name: `Group${value}`, model: Schema.Null, message: Schema.Never }).make({
              init: () => null,
              update: ($) => $.model,
              view: (h) =>
                h.el("optgroup").attr("label", value).children(h.option.attr("value", value).prop("selected", false))
            }),
            Layer.effectDiscard(Effect.suspend(() => gated ? Deferred.await(gate) : Effect.void))
          )
        const [First, Second] = [group("a", gates[0]), group("b", gates[1])]
        const Picker = Html.component({ name: "MultiPicker", model: Schema.Null, message: Schema.String }).make({
          init: () => null,
          update: ($, message) => {
            seen.push(message)
            return $.model
          },
          view: (h) =>
            h.select.attrs({ name: "pick", multiple: "" }).on("change", ({ value }) => value).children(
              First(h, { key: "a" }),
              Second(h, { key: "b" })
            )
        })
        const rendered = yield* HtmlServer.renderToHtml(Picker, {})
        gated = true
        const app = yield* container(rendered.html)
        const root = yield* HtmlHydrate.hydrateEffect(Picker, {}, app, rendered.state)
        yield* tick
        yield* Deferred.succeed(gates[0], undefined)
        yield* tick

        const select = named<HTMLSelectElement>(app, "pick")
        select.options[1]!.selected = true
        select.dispatchEvent(new Event("change", { bubbles: true }))
        yield* tick
        assert.deepStrictEqual(seen, ["b"])

        yield* Deferred.succeed(gates[1], undefined)
        yield* root.adopted
        yield* tick
        assert.deepStrictEqual(seen, ["b"])
      }).pipe(Effect.scoped))

    it.effect("keep an adopted controlled textarea's value and FormData entry", () =>
      Effect.gen(function*() {
        const Post = Html.component({
          name: "Post",
          model: Schema.Struct({ body: Schema.String }),
          message: Schema.Never
        }).make({
          init: () => ({ body: "My existing post" }),
          update: ($) => $.model,
          view: (h, model) => h.form(h.textarea.attr("name", "body").value(model.body))
        })
        const rendered = yield* HtmlServer.renderToHtml(Post, {})
        const state = JSON.parse(HtmlServer.serializeState(rendered.state))
        const app = yield* container(rendered.html)
        const form = app.querySelector("form")!
        const textarea = app.querySelector("textarea")!
        assert.strictEqual(textarea.value, "My existing post")
        const root = yield* HtmlHydrate.hydrateEffect(Post, {}, app, state, {
          head: false
        })
        yield* root.adopted
        assert.strictEqual(app.querySelector("textarea"), textarea)
        assert.strictEqual(textarea.value, "My existing post")
        assert.strictEqual(new FormData(form).get("body"), "My existing post")
        assert.strictEqual(root.model()!.body, "My existing post")
      }).pipe(Effect.scoped))
  })

  describe("a place whose dependencies load after the first pass", () => {
    class Panel extends Feature.Service<Panel>()("Panel", { props: Schema.Struct({}) }) {}
    const Failed = UiSchema.TaggedEnum({ Failed: {} })
    let gate: Effect.Effect<void, string> = Effect.void
    const closeGate = Effect.fnUntraced(function*(then: Effect.Effect<void, string>) {
      const latch = yield* Deferred.make<void>()
      gate = Effect.andThen(Deferred.await(latch), then)
      const open = Deferred.succeed(latch, undefined)
      yield* Effect.addFinalizer(() =>
        Effect.andThen(
          open,
          Effect.sync(() => {
            gate = Effect.void
          })
        )
      )
      return open
    })
    const Section = Component.provide(
      Html.component({
        name: "Section",
        model: Schema.Null,
        message: Failed,
        children: () => ({ panel: Component.child(Panel, { key: "b" }) })
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => {
          const fallback = (result: { readonly _tag: string }) =>
            result._tag === "Failure" ? h.input.value("failed") : h.p("loading")
          return h.section(Panel.render(h, { key: "p", props: {}, fallback }), h.children.panel({ fallback }))
        }
      }),
      Layer.effectDiscard(Effect.suspend(() => gate)),
      { onFailure: () => Failed.Failed() }
    )
    const app = (panel: Layer.Layer<Panel>) =>
      Html.component({
        name: "App",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.main(Section(h, {}))
      }).pipe(Component.provide(panel))
    const Article = Html.component({
      name: "Article",
      model: Schema.Null,
      message: Schema.Never
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) => h.article(h.h2("title"), h.p("body"))
    })
    const loading = <A>(module: A) => {
      let release!: () => void
      const loaded = new Promise<void>((resolve) => release = resolve)
      return [() => loaded.then(() => module), release] as const
    }

    it.effect("keeps Features' nodes, and a lazy child's inside them, while the Layer and module load, then adopts them", () =>
      Effect.gen(function*() {
        const outlet = (load: () => Promise<typeof Article>) => {
          const LazyArticle = Component.lazy("LazyArticle", load)
          return Panel.toLayer(
            Html.component({
              name: "Outlet",
              props: Panel.props,
              model: Schema.Null,
              message: Schema.Never
            }).make({
              init: () => null,
              update: ($) => $.model,
              view: (h) => LazyArticle(h, { key: "a", fallback: () => h.p("loading article") })
            })
          )
        }
        const rendered = yield* HtmlServer.renderToHtml(app(outlet(() => Promise.resolve(Article))), {})
        const open = yield* closeGate(Effect.void)
        const [load, release] = loading(Article)
        const root = yield* container(rendered.html)
        const server = [...root.querySelectorAll("*")]
        const hydrated = yield* HtmlHydrate.hydrateEffect(app(outlet(load)), {}, root, rendered.state)
        yield* tick
        sameElements(root, server)
        yield* open
        yield* tick
        sameElements(root, server)
        release()
        yield* hydrated.adopted
        sameElements(root, server)
        assert.strictEqual(comments(root), 0)
      }).pipe(Effect.scoped))

    it.effect("builds fresh failure fallbacks over Features' held nodes when the Layer fails", () =>
      Effect.gen(function*() {
        const App = app(Panel.toLayer(
          Html.component({
            name: "Field",
            props: Panel.props,
            model: Schema.Null,
            message: Schema.Never
          }).make({
            init: () => null,
            update: ($) => $.model,
            view: (h) => h.input.value("server")
          })
        ))
        const rendered = yield* HtmlServer.renderToHtml(App, {})
        const fail = yield* closeGate(Effect.fail("offline"))
        const root = yield* container(rendered.html)
        const server = [...root.querySelectorAll("*")]
        const hydrated = yield* HtmlHydrate.hydrateEffect(App, {}, root, rendered.state)
        yield* tick
        sameElements(root, server)
        const served = [...root.querySelectorAll("input")]
        for (const input of served) {
          input.value = "typed"
          input.dispatchEvent(new Event("input", { bubbles: true }))
        }
        yield* fail
        yield* hydrated.adopted
        yield* tick
        const [main, section] = server
        assert.strictEqual(root.querySelector("main"), main)
        assert.strictEqual(root.querySelector("section"), section)
        assert.deepStrictEqual(
          [...root.querySelectorAll("input")].map((input) => [served.includes(input), input.value]),
          [[false, "failed"], [false, "failed"]]
        )
        assert.strictEqual(comments(root), 0)
      }).pipe(Effect.scoped))

    it.effect("adopts a lazy child after an empty text child once its module loads", () =>
      Effect.gen(function*() {
        const Empty = Html.component({
          name: "Empty",
          model: Schema.Null,
          message: Schema.Never
        }).make({
          init: () => null,
          update: ($) => $.model,
          view: (h) => h.text("")
        })
        const app = (load: () => Promise<typeof Article>) => {
          const LazyArticle = Component.lazy("LazyArticle", load)
          return Html.component({
            name: "App",
            model: Schema.Null,
            message: Schema.Never
          }).make({
            init: () => null,
            update: ($) => $.model,
            view: (h) => h.section(Empty(h, {}), LazyArticle(h, { key: "a", fallback: () => h.p("loading") }))
          })
        }
        const rendered = yield* HtmlServer.renderToHtml(app(() => Promise.resolve(Article)), {})
        const [load, release] = loading(Article)
        const root = yield* container(rendered.html)
        const server = [...root.querySelectorAll("*")]
        const hydrated = yield* HtmlHydrate.hydrateEffect(app(load), {}, root, rendered.state)
        yield* tick
        sameElements(root, server)
        release()
        yield* hydrated.adopted
        sameElements(root, server)
        assert.strictEqual(root.textContent, "titlebody")
        assert.strictEqual(comments(root), 0)
      }).pipe(Effect.scoped))
  })

  describe("setProps", () => {
    it.effect("keeps props updated while a hydrated root waits for its Layer", () =>
      Effect.gen(function*() {
        const GatedRow = Component.provide(
          Row,
          Layer.effectDiscard(Effect.suspend(() => layerGate))
        )
        const rendered = yield* HtmlServer.renderToHtml(GatedRow, {
          label: "one"
        })
        const latch = yield* Deferred.make<void>()
        layerGate = Deferred.await(latch)
        const app = yield* container(rendered.html)
        const log = MessageLog.makeMemory()
        const root = yield* HtmlHydrate.hydrateEffect(
          GatedRow,
          { label: "one" },
          app,
          rendered.state
        ).pipe(Effect.provideService(MessageLog.MessageLog, log))

        root.setProps({ label: "two" })
        yield* tick
        yield* Deferred.succeed(latch, undefined)
        yield* root.adopted
        yield* tick

        assert.strictEqual(app.textContent, "two0 clickedrow two")
        const replay = Story.fromLog(GatedRow, log.entries())
        assert.deepStrictEqual(replay.props, { label: "two" })
      }).pipe(
        Effect.ensuring(Effect.sync(() => layerGate = Effect.void)),
        Effect.scoped
      ))
  })

  describe("root props", () => {
    const News = Html.component({
      name: "News",
      props: Schema.Struct({
        items: Schema.Array(Schema.String),
        publishedAt: Schema.Date
      }),
      model: Schema.Null,
      message: Schema.Never
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) =>
        h.ol.attr("data-at", String(h.props.publishedAt.getTime())).children(
          ...h.props.items.map((title) => h.li.key(title).children(title))
        )
    })
    const props = {
      items: ["first story", "second story"],
      publishedAt: new Date(1000)
    }

    it.effect("adopts server nodes using root props included in the state", () =>
      Effect.gen(function*() {
        const rendered = yield* HtmlServer.renderToHtml(News, props, {
          includeProps: true
        })
        const state = JSON.parse(HtmlServer.serializeState(rendered.state))
        const app = yield* container(rendered.html)
        const server = [...app.querySelectorAll("*")]
        const root = yield* HtmlHydrate.hydrateEffect(
          News,
          HtmlHydrate.decodeProps(News, state),
          app,
          state
        )
        yield* root.adopted
        sameElements(app, server)
        assert.deepStrictEqual(texts(app, "li"), props.items)
        assert.strictEqual(
          app.querySelector("ol")!.getAttribute("data-at"),
          "1000"
        )
      }).pipe(Effect.scoped))

    it.effect("leaves out root props that don't encode, with a warning, instead of failing the render", () => {
      const warnings: Array<string> = []
      const logger = Logger.make<unknown, void>((options) => {
        if (options.logLevel === "Warn") warnings.push(String(options.message))
      })
      const SecretProps = Html.component({
        name: "SecretProps",
        props: Schema.Struct({ token: Schema.Redacted(Schema.String) }),
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.p("ok")
      })
      const key = Symbol.for("key")
      const SymbolProps = Html.component({
        name: "SymbolProps",
        // Suspended, the field's codec is built only when it is parsed.
        props: Schema.Struct({
          child: Schema.suspend(() => Schema.Struct({ [key]: Schema.String }))
        }),
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.p("ok")
      })
      return Effect.gen(function*() {
        const secret = yield* HtmlServer.renderToHtml(
          SecretProps,
          { token: Redacted.make("top-secret") },
          { includeProps: true }
        )
        assert.notInclude(HtmlServer.serializeState(secret.state), "top-secret")
        const symbol = yield* HtmlServer.renderToHtml(
          SymbolProps,
          { child: { [key]: "value" } },
          { includeProps: true }
        )
        assert.isUndefined(symbol.state["~props"])
        assert.strictEqual(warnings.length, 2)
        const error = yield* Effect.flip(
          HtmlHydrate.decodeProps(SymbolProps, { "~props": { child: {} } })
        )
        assert.isTrue(Schema.isSchemaError(error))
      }).pipe(Effect.provide(Logger.layer([logger])))
    })
  })

  describe("readers of a query the server shipped", () => {
    interface Side {
      serving: boolean
      gate: Effect.Effect<void>
    }
    // Renders `app` on the server, then hydrates it, after `edit`, with `gate` held until `open`.
    const hydrateHeld = Effect.fnUntraced(function*(
      app: (side: Side) => any,
      props: object,
      edit?: (rendered: { html: string; state: any }) => void
    ) {
      const side: Side = { serving: true, gate: Effect.void }
      const App = app(side)
      const rendered = yield* HtmlServer.renderToHtml<string, any, any, any, any, never, any>(App, props)
      side.serving = false
      edit?.(rendered)
      const latch = yield* Deferred.make<void>()
      side.gate = Deferred.await(latch)
      const root = yield* container(rendered.html)
      const server = root.textContent
      const hydrated = yield* HtmlHydrate.hydrateEffect<string, any, any, any, any, never, any>(
        App,
        props,
        root,
        rendered.state
      )
      yield* tick
      return { root, server, hydrated, open: Deferred.succeed(latch, undefined) }
    })
    const Secret = Schema.Struct({ password: Schema.Redacted(Schema.String) })
    const shown = (result: AsyncResult.AsyncResult<string, unknown>) =>
      AsyncResult.isSuccess(result) ? result.value : AsyncResult.isFailure(result) ? "failed" : "loading"

    // The Feature resolves only after the root's Layer builds, and a child with its own `Query.layer()` cache stays
    // pending, so the Feature's cache stays partly open. A second reader mounts after the first client emission. With
    // `adoptLater`, an adopted sibling holds the root's window until after the Feature's readers have mounted.
    it.effect("deferred readers inside a Query.layer() Layer show the shipped stream values, then their own streams", () =>
      Effect.forEach([false, true], (adoptLater) =>
        Effect.gen(function*() {
          let opens = 0
          const never = new Promise<void>(() => {})
          let adopt!: () => void
          const adoptGate = new Promise<void>((resolve) => adopt = resolve)
          const { open, root, server } = yield* hydrateHeld((side) => {
            const gated = (gate: Promise<void>) =>
              Layer.effectDiscard(Effect.suspend(() => side.serving ? Effect.void : Effect.promise(() => gate)))
            class Account extends Query.StreamService<Account>()("hydrate/Account", {
              args: Schema.Struct({ id: Schema.String }),
              success: Schema.String,
              error: Schema.Never
            }) {
              static readonly layer = this.toLayer(({ id }) =>
                side.serving ? Stream.succeed(id + "-server") : Stream.unwrap(Effect.sync(() => {
                  opens++
                  return Stream.concat(Stream.succeed(id + "-client"), Stream.never)
                }))
              )
            }
            class Page extends Feature.Service<Page>()("hydrate/Page", { props: Schema.Struct({}) }) {}
            const Pending = Html.component({ name: "Pending", model: Secret, message: Schema.Never }).make({
              init: () => ({ password: Redacted.make("") }),
              update: ($) => $.model,
              view: (h) => h.p("pending")
            }).pipe(Component.provide(Layer.merge(Query.layer(), gated(never))))
            const Second = Html.component({
              name: "Second",
              model: Schema.Null,
              message: Schema.Never,
              queries: { b: { query: Account, args: () => ({ id: "b" }) } }
            }).make({
              init: () => null,
              update: ($) => $.model,
              view: (h) => h.p(shown(h.queries.b))
            })
            const Settings = Html.component({
              name: "Settings",
              props: Page.props,
              model: Secret,
              message: Schema.Never,
              queries: { a: { query: Account, args: () => ({ id: "a" }) } }
            }).make({
              init: () => ({ password: Redacted.make("") }),
              update: ($) => $.model,
              view: (h) =>
                h.div(
                  h.p(shown(h.queries.a)),
                  side.serving || shown(h.queries.a) === "a-client" ? Second(h, { key: "b" }) : null,
                  Pending(h, { key: "s" })
                )
            })
            const Slow = Html.component({ name: "Slow", model: Schema.Null, message: Schema.Never }).make({
              init: () => null,
              update: ($) => $.model,
              view: (h) => h.p("slow")
            }).pipe(Component.provide(gated(adoptGate)))
            return Html.component({
              name: "Workspace",
              model: adoptLater ? Schema.Null : Secret,
              message: Schema.Never
            }).make({
              init: () => adoptLater ? null : ({ password: Redacted.make("") }) as any,
              update: ($) => $.model,
              view: (h) =>
                h.main(
                  Page.render(h, { key: "p", props: {}, fallback: () => h.p("loading page") }),
                  adoptLater ? Slow(h, { key: "w" }) : null
                )
            }).pipe(Component.provide(
              Layer.merge(
                Page.toLayer(Settings.pipe(Component.provide(Query.layer()))),
                Layer.effectDiscard(Effect.suspend(() => side.gate))
              ).pipe(
                Layer.provideMerge(Account.layer),
                Layer.provideMerge(Query.layer())
              )
            ))
          }, {})
          const slow = adoptLater ? "slow" : ""
          assert.strictEqual(server, "a-serverb-serverpending" + slow)
          yield* open
          yield* tick
          if (adoptLater) {
            assert.strictEqual(root.textContent, "a-serverpending" + slow)
            adopt()
            yield* tick
          }
          // The second reader mounts on the first emission, and its stream emits on the next tick.
          yield* tick
          assert.strictEqual(root.textContent, "a-clientb-clientpending" + slow)
          assert.strictEqual(opens, 2)
        }).pipe(Effect.scoped), { discard: true }))

    it.effect("a deferred reader shows the shipped value while its Layer builds, and nothing refetches", () =>
      Effect.gen(function*() {
        let fetches = 0
        const { hydrated, open, root, server } = yield* hydrateHeld((side) => {
          class Account extends Query.Service<Account>()("hydrate/FreshAccount", {
            success: Schema.String,
            error: Schema.Never,
            staleTime: 0
          }) {
            static readonly layer = this.toLayer(() =>
              Effect.suspend(() => {
                if (side.serving) return Effect.succeed("ada@example.com")
                fetches++
                return Effect.never
              })
            )
          }
          const Line = Html.component({
            name: "Line",
            model: Schema.Null,
            message: Schema.Never,
            queries: { account: { query: Account, args: () => ({}) } }
          }).make({
            init: () => null,
            update: ($) => $.model,
            view: (h) => h.i(shown(h.queries.account))
          })
          const Email = Html.component({
            name: "Email",
            model: Secret,
            message: Schema.Never,
            queries: { account: { query: Account, args: () => ({}) } }
          }).make({
            init: () => ({ password: Redacted.make("") }),
            update: ($) => $.model,
            view: (h) => h.p(shown(h.queries.account), Line(h, { key: "l" }))
          })
          return Html.component({
            name: "Settings",
            model: Schema.Null,
            message: Schema.Never,
            queries: { account: { query: Account, args: () => ({}) } }
          }).make({
            init: () => null,
            update: ($) => $.model,
            view: (h) => h.section(h.h2(shown(h.queries.account)), Email(h, { key: "e" }))
          }).pipe(Component.provide(
            Layer.merge(Account.layer, Layer.effectDiscard(Effect.suspend(() => side.gate)))
          ))
        }, {})
        assert.strictEqual(server, "ada@example.com".repeat(3))
        assert.strictEqual(root.textContent, server)
        yield* open
        yield* hydrated.adopted
        yield* tick
        assert.strictEqual(root.textContent, server)
        assert.strictEqual(fetches, 0)
      }).pipe(Effect.scoped))

    // Ada's deferred Person is rebuilt for Bob, or replaced by a new one at the same path.
    it.effect("a Query.layer() built for other data while the page hydrates starts empty", () =>
      Effect.forEach(
        [["bob"], ["", "bob"]],
        (people) =>
          Effect.gen(function*() {
            const { hydrated, open, root } = yield* hydrateHeld((side) => {
              class Account extends Query.Service<Account>()("hydrate/KeyedAccount", {
                success: Schema.String,
                error: Schema.Never,
                staleTime: "1 minute"
              }) {}
              const Person = Component.provide(
                Html.component({
                  name: "Person",
                  props: Schema.Struct({ person: Schema.String }),
                  model: Secret,
                  message: Schema.Never,
                  queries: { account: { query: Account, args: () => ({}) } }
                }).make({
                  init: () => ({ password: Redacted.make("") }),
                  update: ($) => $.model,
                  view: (h) => h.p(shown(h.queries.account))
                }),
                {
                  key: (props) => props.person,
                  layer: (person) =>
                    Account.toLayer(() => Effect.succeed(`${person}@example.com`)).pipe(
                      Layer.provideMerge(Query.layer()),
                      Layer.merge(Layer.effectDiscard(Effect.suspend(() => person === "bob" ? side.gate : Effect.void)))
                    )
                }
              )
              // Its Layer keeps the page hydrating.
              const Pending = Component.provide(
                Html.component({ name: "Pending", model: Schema.Null, message: Schema.Never }).make({
                  init: () => null,
                  update: ($) => $.model,
                  view: (h) => h.i("pending")
                }),
                Layer.effectDiscard(Effect.suspend(() => side.gate))
              )
              return Html.component({
                name: "People",
                props: Schema.Struct({ person: Schema.String }),
                model: Schema.Null,
                message: Schema.Never
              }).make({
                init: () => null,
                update: ($) => $.model,
                view: (h) =>
                  h.div(
                    h.props.person === ""
                      ? null
                      : Person(h, { key: "p", props: { person: h.props.person } }),
                    Pending(h, { key: "w" })
                  )
              })
            }, { person: "ada" })
            assert.strictEqual(root.textContent, "ada@example.compending")
            for (const person of people) {
              hydrated.setProps({ person })
              yield* tick
            }
            assert.strictEqual(root.textContent, "loadingpending")
            yield* open
            yield* tick
            assert.strictEqual(root.textContent, "bob@example.compending")
            yield* hydrated.adopted
          }).pipe(Effect.scoped),
        { discard: true }
      ))

    it.effect("an adopted reader keeps its own result while its Layer builds", () =>
      Effect.gen(function*() {
        const { hydrated, open, root } = yield* hydrateHeld(
          (side) => {
            class Account extends Query.Service<Account>()("hydrate/FailingAccount", {
              success: Schema.String,
              error: Schema.String,
              staleTime: "1 minute"
            }) {
              static readonly layer = this.toLayer(() => side.serving ? Effect.fail("nope") : Effect.never)
            }
            return Html.component({
              name: "Settings",
              model: Schema.Null,
              message: Schema.Never,
              queries: { account: { query: Account, args: () => ({}) } }
            }).make({
              init: () => null,
              update: ($) => $.model,
              view: (h) => h.p(AsyncResult.value(h.queries.account).pipe(Option.getOrElse(() => "none")))
            }).pipe(Component.provide(
              Layer.merge(Account.layer, Layer.effectDiscard(Effect.suspend(() => side.gate)))
            ))
          },
          {},
          (rendered) => {
            // A previous Success that `~query` doesn't carry.
            rendered.state["/Settings"].queries.account = ["{}", 1, ["nope"], ["ada@example.com", 0]]
            rendered.html = rendered.html.replace("none", "ada@example.com")
          }
        )
        assert.strictEqual(root.textContent, "ada@example.com")
        yield* open
        yield* hydrated.adopted
      }).pipe(Effect.scoped))

    // Nothing is adopted, so the root's window closes before the Feature's `Query.layer()` cache is built, and the
    // Feature's Layer settles a step later. The reader inherits that cache under a Layer of its own, which a second gate
    // holds and which builds a private cache.
    it.effect("a late Query.layer() cache keeps a shipped Failure, and a shipped Success with staleTime 0, without fetching", () =>
      Effect.forEach([["fail", "failed"], ["fresh", "ada"]] as const, ([mode, shows]) =>
        Effect.gen(function*() {
          let fetches = 0
          let release!: () => void
          const childGate = new Promise<void>((resolve) => release = resolve)
          const { hydrated, open, root, server } = yield* hydrateHeld((side) => {
            class Account extends Query.Service<Account>()("hydrate/LateAccount", {
              success: Schema.String,
              error: Schema.String,
              staleTime: 0
            }) {
              static readonly layer = this.toLayer(() =>
                Effect.suspend(() => {
                  if (side.serving) return mode === "fail" ? Effect.fail("nope") : Effect.succeed("ada")
                  fetches++
                  return Effect.never
                })
              )
            }
            class Page extends Feature.Service<Page>()("hydrate/LatePage", { props: Schema.Struct({}) }) {}
            const Line = Html.component({
              name: "Line",
              model: Schema.Null,
              message: Schema.Never,
              queries: { account: { query: Account, args: () => ({}) } }
            }).make({
              init: () => null,
              update: ($) => $.model,
              view: (h) => h.p(shown(h.queries.account))
            }).pipe(Component.provide(
              Layer.effectDiscard(Effect.suspend(() => side.serving ? Effect.void : Effect.promise(() => childGate)))
                .pipe(Layer.provide(Query.layer()))
            ))
            const Settings = Html.component({
              name: "Settings",
              props: Page.props,
              model: Secret,
              message: Schema.Never
            }).make({
              init: () => ({ password: Redacted.make("") }),
              update: ($) => $.model,
              view: (h) => h.div(Line(h, { key: "l" }))
            })
            return Html.component({ name: "Workspace", model: Secret, message: Schema.Never }).make({
              init: () => ({ password: Redacted.make("") }),
              update: ($) => $.model,
              view: (h) => h.main(Page.render(h, { key: "p", props: {}, fallback: () => h.p("loading page") }))
            }).pipe(Component.provide(
              Layer.merge(
                Page.toLayer(
                  Settings.pipe(Component.provide(Layer.merge(Query.layer(), Layer.effectDiscard(Effect.yieldNow))))
                ),
                Layer.effectDiscard(Effect.suspend(() => side.gate))
              ).pipe(Layer.provideMerge(Account.layer), Layer.provideMerge(Query.layer()))
            ))
          }, {})
          yield* open
          yield* hydrated.adopted
          yield* tick
          assert.strictEqual(server, shows)
          assert.strictEqual(root.textContent, shows)
          release()
          yield* tick
          assert.strictEqual(root.textContent, shows)
          assert.strictEqual(fetches, 0)
        }).pipe(Effect.scoped), { discard: true }))
  })
})
