// @vitest-environment happy-dom
import { DevTools } from "@effect/ui-devtools"
import { afterEach, describe, it } from "@effect/vitest"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Assert } from "effect/testing"
import { Command, Component, Feature, MessageLog, UiSchema } from "effect/ui"
import { BrowserHost, Html } from "effect/ui/html"
import { HtmlLocator } from "effect/ui/html/testing"
import { type Capture, play } from "./fixtures/TwoEditors.ts"
import { playTwoWrites, secret } from "./fixtures/TwoWrites.ts"

const wait = (ms: number) => Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))
const settle = wait(10)
const token = "tok_live_9f2c"

const text = (node: Element | null | undefined) => (node?.textContent ?? "").replace(/\s+/g, " ").trim()

const overlay = () =>
  document.querySelector<HTMLIFrameElement>("iframe[data-effect-ui-devtools]")!
    .contentDocument!.body

const mount = Effect.fnUntraced(function*(capture: Capture, size?: number) {
  localStorage.clear()
  const memory = MessageLog.makeMemory({ size: 500 })
  const services = yield* Layer.build(
    MessageLog.fanout([
      size === undefined ? DevTools.layer() : DevTools.layer({ size }),
      Layer.succeed(MessageLog.MessageLog, memory)
    ])
  )
  const app = yield* play(capture).pipe(Effect.provide(services))
  yield* settle
  return { app, memory, root: overlay(), services }
})

const sized = (root: HTMLElement) => {
  const view = root.ownerDocument.defaultView!
  const prototype = view.HTMLElement.prototype
  const clientHeight = Object.getOwnPropertyDescriptor(prototype, "clientHeight") ??
    Object.getOwnPropertyDescriptor(view.Element.prototype, "clientHeight")
  const rect = view.Element.prototype.getBoundingClientRect
  const timeline = (element: Element) => element.matches(".timeline, .timeline > .rows")
  Object.defineProperty(prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return timeline(this) ? 2000 : clientHeight?.get?.call(this) ?? 0
    }
  })
  view.Element.prototype.getBoundingClientRect = function(this: Element) {
    return timeline(this) ? new view.DOMRect(0, 0, 340, 2000) : rect.call(this)
  }
}

const open = Effect.fnUntraced(function*(root: HTMLElement) {
  sized(root)
  HtmlLocator.click(
    HtmlLocator.getByRole(root, "button", {
      name: "Open the Effect UI inspector"
    })
  )
  for (
    let tries = 0;
    tries < 50 && root.querySelectorAll(".row").length <= 4;
    tries++
  ) yield* settle
})

const click = Effect.fnUntraced(function*(element: Element) {
  HtmlLocator.click(element)
  yield* settle
})

const stopRecording = Effect.fnUntraced(function*(
  root: HTMLElement,
  label: string
) {
  yield* click(root.querySelector(".stop > summary")!)
  yield* click(
    HtmlLocator.getByRole(root, "button", { name: "Stop recording " + label })
  )
})

const showActive = (root: HTMLElement) =>
  click(
    HtmlLocator.getByRole(root, "button", { name: "Show active instances" })
  )

const instance = (root: HTMLElement, name: string) => root.querySelector(`[data-instance="${name}"]`)!

const status = (root: HTMLElement, name: string) => text(instance(root, name).querySelector(".status")!)

const find = Effect.fnUntraced(function*(root: HTMLElement, value: string) {
  HtmlLocator.type(
    HtmlLocator.getByRole(root, "searchbox", { name: "Find an instance" }),
    value
  )
  yield* settle
})

const entry = (root: HTMLElement, name: RegExp) => {
  const found = HtmlLocator.queryAllByRole(root, "button", { name }).filter((
    node
  ) => node.classList.contains("row-button"))
  Assert.greaterThan(found.length, 0, "no timeline entry named " + name)
  return found
}

const oldest = (root: HTMLElement, name: RegExp) => entry(root, name).at(-1)!

const steps = (root: HTMLElement) =>
  Array.from(root.querySelectorAll(".chain .step")).map((step) => ({
    step,
    kind: step.getAttribute("data-step")! +
      (step.hasAttribute("data-index")
        ? " " + step.getAttribute("data-index")
        : ""),
    what: text(step.querySelector(".what")),
    args: text(step.querySelector(".args"))
  }))

const step = (root: HTMLElement, kind: string, what?: RegExp) => {
  const found = steps(root).find((step) => step.kind === kind && (what === undefined || what.test(step.what)))
  Assert.defined(
    found,
    "no chain step " + kind + " in " +
      JSON.stringify(steps(root).map((step) => step.kind + ": " + step.what))
  )
  return found!
}

const headline = (root: HTMLElement) => text(root.querySelector(".ehead .headline"))
const subtitle = (root: HTMLElement) => text(root.querySelector(".ehead .sub"))

const follow = (root: HTMLElement, kind: string, selector = "button.ref") =>
  click(step(root, kind).step.querySelector(selector)!)

const tab = (root: HTMLElement, name: RegExp) => click(HtmlLocator.getByRole(root, "tab", { name }))

const selectClickedSave = Effect.fnUntraced(
  function*(root: HTMLElement, pick = oldest) {
    yield* click(instance(root, "Editor[n2]"))
    yield* click(pick(root, /Update ClickedSave$/))
  }
)

const commonChecks = Effect.fnUntraced(function*(root: HTMLElement) {
  const changed = root.querySelectorAll(".tree .tl[data-change=changed]")
  Assert.strictEquals(changed.length, 1)
  Assert.strictEquals(changed[0].querySelector(".k")?.textContent, "status")
  Assert.strictEquals(changed[0].querySelector("del")?.textContent, "\"Dirty\"")
  Assert.strictEquals(changed[0].querySelector("ins")?.textContent, "\"Saving\"")
  Assert.includes(
    text(HtmlLocator.getByRole(root, "tab", { name: /Model/ })),
    "1 change"
  )

  yield* tab(root, /Raw/)
  const copied: Array<string> = []
  Object.defineProperty(
    root.ownerDocument.defaultView!.navigator,
    "clipboard",
    {
      configurable: true,
      value: {
        writeText: (value: string) => Promise.resolve(void copied.push(value))
      }
    }
  )
  yield* click(HtmlLocator.getByRole(root, "button", { name: "Copy frame" }))
  Assert.strictEquals(copied.length, 1)
  Assert.includes(copied[0], "\"~redacted\": true")
  Assert.notIncludes(copied[0], token)
  Assert.includes(text(root.querySelector(".raw")), "\"~redacted\": true")
  Assert.notIncludes(root.textContent, token)
  yield* tab(root, /Model/)
})

const lifecycle = (root: HTMLElement, kind: string) =>
  Array.from(root.querySelectorAll(`.life tr[data-kind=${kind}] > *`)).map((
    cell
  ) => text(cell))

const PairMessage = UiSchema.TaggedEnum({ ClickedAdd: {} })

class Slot extends Feature.Service<Slot>()("test/Slot", { props: Schema.Struct({}) }) {}

const SlotView = Html.component({
  name: "SlotView",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.strong("ready")
})

const Shown = Html.component({
  name: "Shown",
  props: Schema.Struct({ n: Schema.Number }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.span.children(String(h.props.n))
})

const Pair = Html.component({
  name: "Pair",
  model: Schema.Struct({ n: Schema.Number }),
  message: PairMessage
}).make({
  init: () => ({ n: 0 }),
  update: { ClickedAdd: ($) => $.evolve({ n: $.model.n + 1 }) },
  view: (h, model) =>
    h.div(
      h.button.on("click", PairMessage.ClickedAdd()).children("Add"),
      Slot.render(h, { key: "s", props: {}, fallback: () => h.em("fallback") }),
      Shown(h, { key: "a", props: { n: model.n } }),
      Shown(h, { key: "b", props: { n: model.n } })
    )
}).pipe(Component.provide(Slot.toLayer(SlotView)))

describe("DevTools overlay", { concurrent: false }, () => {
  afterEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it.live("aligns exclusion across encodeKeys, disables paint on excluded links, and keeps evicted baselines", () =>
    Effect.gen(function*() {
      const EncodedMessage = Schema.Union([
        Schema.Struct({ _tag: Schema.Literal("Move") }).pipe(
          Schema.encodeKeys({ _tag: "kind" })
        ),
        Schema.Struct({ _tag: Schema.Literal("Commit") }).pipe(
          Schema.encodeKeys({ _tag: "kind" })
        )
      ])
      const Encoded = Html.component({
        name: "Encoded",
        model: Schema.Struct({ x: Schema.Number, c: Schema.Number }),
        message: EncodedMessage
      }).make({
        init: () => ({ x: 0, c: 0 }),
        update: {
          Move: ($) => $.evolve({ x: $.model.x + 1 }),
          Commit: ($) => $.evolve({ c: $.model.c + 1 })
        },
        view: (h, model) =>
          h.div(
            h.output.children(`${model.x}:${model.c}`),
            h.button.on("click", { _tag: "Move" }).children("Move"),
            h.button.on("click", { _tag: "Commit" }).children("Commit")
          )
      })
      yield* Effect.scoped(Effect.gen(function*() {
        const app = document.body.appendChild(document.createElement("div"))
        yield* Effect.addFinalizer(() => Effect.sync(() => app.remove()))
        yield* Layer.build(DevTools.layer({ exclude: ["Move"] })).pipe(
          Effect.flatMap((services) =>
            BrowserHost.mountEffect(Encoded, {}, app).pipe(
              Effect.provide(services)
            )
          )
        )
        yield* settle
        const root = overlay()
        yield* open(root)
        const move = HtmlLocator.getByRole(app, "button", { name: "Move" })
        const commit = HtmlLocator.getByRole(app, "button", { name: "Commit" })
        yield* click(move)
        yield* click(move)
        Assert.strictEquals(root.querySelectorAll(".row").length, 1)
        yield* click(commit)
        Assert.strictEquals(root.querySelectorAll(".row").length, 2)
        const clear = () =>
          HtmlLocator.getByRole(root, "button", {
            name: "Clear"
          }) as HTMLButtonElement
        yield* click(oldest(root, /Mounted$/))
        yield* click(
          HtmlLocator.getByRole(root, "button", { name: "Time travel" })
        )
        Assert.strictEquals(
          app.nextElementSibling?.querySelector("output")?.textContent,
          "0:0"
        )
        Assert.isTrue(clear().disabled)
        yield* click(root.querySelector(".row-button")!)
        Assert.strictEquals(
          app.nextElementSibling?.querySelector("output")?.textContent,
          "2:1"
        )
        yield* click(
          HtmlLocator.getByRole(root, "button", {
            name: "Resume the live page"
          })
        )
        Assert.isFalse(clear().disabled)

        // Stop recording reads the raw message's tag, not the encoded "kind".
        yield* click(
          HtmlLocator.getByRole(root, "button", {
            name: "Start recording Move"
          })
        )
        yield* click(move)
        yield* click(root.querySelector(".row-button")!)
        yield* stopRecording(root, "Move in Encoded")
        Assert.defined(
          HtmlLocator.getByRole(root, "button", {
            name: "Start recording Move in Encoded"
          })
        )
      }))
      localStorage.clear()
      sessionStorage.clear()

      const PairMoveMessage = UiSchema.TaggedEnum({ Move: {}, Commit: {} })
      const Peer = Html.component({
        name: "Peer",
        props: Schema.Struct({ label: Schema.String }),
        model: Schema.Struct({ v: Schema.Number }),
        message: PairMoveMessage
      }).make({
        init: () => ({ v: 0 }),
        update: {
          Move: ($) => $.evolve({ v: $.model.v + 1 }),
          Commit: ($) => $.evolve({ v: $.model.v + 10 })
        },
        view: (h, model) =>
          h.div(
            h.output.attr("data-peer", h.props.label).children(String(model.v)),
            h.button.on("click", PairMoveMessage.Move()).children(
              "Move " + h.props.label
            ),
            h.button.on("click", PairMoveMessage.Commit()).children(
              "Commit " + h.props.label
            )
          )
      })
      const Two = Html.component({
        name: "Two",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) =>
          h.main(
            Peer(h, { key: "a", props: { label: "A" } }),
            Peer(h, { key: "b", props: { label: "B" } })
          )
      })
      yield* Effect.scoped(Effect.gen(function*() {
        const app = document.body.appendChild(document.createElement("div"))
        yield* Effect.addFinalizer(() => Effect.sync(() => app.remove()))
        yield* Layer.build(DevTools.layer({ size: 2, exclude: ["Move"] })).pipe(
          Effect.flatMap((services) => BrowserHost.mountEffect(Two, {}, app).pipe(Effect.provide(services)))
        )
        yield* settle
        const root = overlay()
        yield* open(root)
        const moveA = HtmlLocator.getByRole(app, "button", { name: "Move A" })
        const moveB = HtmlLocator.getByRole(app, "button", { name: "Move B" })
        const commitA = HtmlLocator.getByRole(app, "button", {
          name: "Commit A"
        })
        const commitB = HtmlLocator.getByRole(app, "button", {
          name: "Commit B"
        })

        yield* click(moveA)
        yield* click(moveB)
        yield* click(moveA)
        yield* click(commitB)
        const prevLink = root.querySelector(".pane.model .note button.ref")!
        Assert.notNull(prevLink)
        yield* click(prevLink)
        Assert.strictEquals(headline(root), "Move")
        const travel = HtmlLocator.getByRole(root, "button", {
          name: "Time travel"
        }) as HTMLButtonElement
        Assert.isTrue(travel.disabled)
        yield* click(
          HtmlLocator.getByRole(root, "button", {
            name: "Start recording Move"
          })
        )
        Assert.strictEquals(headline(root), "Move")
        yield* click(root.querySelector(".stop > summary")!)
        HtmlLocator.getByRole(root, "button", {
          name: "Stop recording Move in Peer"
        })

        yield* click(commitB)
        yield* click(commitB)
        yield* click(HtmlLocator.getByRole(root, "button", { name: "Clear" }))
        Assert.strictEquals(root.querySelectorAll(".row").length, 0)
        yield* find(root, "peer")
        Assert.notNull(instance(root, "Peer[a]"))
        Assert.notNull(instance(root, "Peer[b]"))
        yield* find(root, "")
        yield* click(commitA)
        const changed = root.querySelectorAll(".tree .tl[data-change=changed]")
        Assert.strictEquals(changed.length, 1)
        Assert.strictEquals(changed[0].querySelector(".k")?.textContent, "v")
        Assert.strictEquals(changed[0].querySelector("del")?.textContent, "2")
        Assert.strictEquals(changed[0].querySelector("ins")?.textContent, "12")
        yield* click(
          HtmlLocator.getByRole(root, "button", { name: "Time travel" })
        )
        Assert.strictEquals(
          app.nextElementSibling?.querySelector("[data-peer=A]")?.textContent,
          "12"
        )
        Assert.strictEquals(
          app.nextElementSibling?.querySelector("[data-peer=B]")?.textContent,
          "31"
        )
        yield* click(
          HtmlLocator.getByRole(root, "button", {
            name: "Resume the live page"
          })
        )
      }))
    }))

  it.live("stops recording by component tag or subtree, hiding and restoring held rows, and remembers rules for the tab", () =>
    Effect.gen(function*() {
      const Tile = Html.component({
        name: "Tile",
        props: Schema.Struct({ on: Schema.Boolean }),
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.output.attr("data-tile", "").children(String(h.props.on))
      })
      const WallMessage = UiSchema.TaggedEnum({ Ticked: {} })
      const Wall = Html.component({
        name: "Wall",
        model: Schema.Struct({ n: Schema.Number }),
        message: WallMessage
      }).make({
        init: () => ({ n: 0 }),
        update: { Ticked: ($) => $.evolve({ n: $.model.n + 1 }) },
        view: (h, model) =>
          h.div(
            h.button.on("click", WallMessage.Ticked()).children("Tick wall"),
            Tile(h, { key: "a", props: { on: model.n % 2 === 1 } }),
            Tile(h, { key: "b", props: { on: model.n % 2 === 0 } })
          )
      })
      const CounterMessage = UiSchema.TaggedEnum({ Ticked: {}, Clicked: {} })
      const Counter = Html.component({
        name: "Counter",
        model: Schema.Number,
        message: CounterMessage
      }).make({
        init: () => 0,
        update: {
          Ticked: ($) => $.model + 1,
          Clicked: ($) => $.model
        },
        view: (h) =>
          h.div(
            h.button.on("click", CounterMessage.Ticked()).children(
              "Tick counter"
            ),
            h.button.on("click", CounterMessage.Clicked()).children("Click")
          )
      })
      const App = Html.component({
        name: "App",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) =>
          h.main(
            Wall(h, { key: "w", props: {} }),
            Counter(h, { key: "c", props: {} })
          )
      })
      const session = Effect.fnUntraced(function*() {
        localStorage.clear()
        const app = document.body.appendChild(document.createElement("div"))
        yield* Effect.addFinalizer(() => Effect.sync(() => app.remove()))
        yield* Layer.build(DevTools.layer({ size: 6 })).pipe(
          Effect.flatMap((services) => BrowserHost.mountEffect(App, {}, app).pipe(Effect.provide(services)))
        )
        yield* settle
        const root = overlay()
        yield* open(root)
        const press = (name: string, times = 1) =>
          Effect.forEach(
            Array.from({ length: times }),
            () => click(HtmlLocator.getByRole(app, "button", { name })),
            { discard: true }
          )
        const rows = (pattern: RegExp) =>
          Array.from(root.querySelectorAll(".row")).filter((row) => pattern.test(text(row)))
        const select = (pattern: RegExp) => click(rows(pattern)[0]!.querySelector(".row-button")!)
        return { app, root, press, rows, select }
      })

      yield* Effect.scoped(Effect.gen(function*() {
        const { app, press, root, rows, select } = yield* session()
        yield* press("Tick wall")
        yield* press("Tick counter")
        yield* select(/TickedWall/)
        yield* stopRecording(root, "Ticked in Wall")
        Assert.strictEquals((rows(/TickedWall/)).length, 0)
        Assert.strictEquals((rows(/TickedCounter/)).length, 1)

        // Stopped ticks and their caused PropsChanged must not evict the click.
        yield* press("Click")
        yield* press("Tick wall", 3)
        Assert.strictEquals((rows(/ClickedCounter/)).length, 1)
        Assert.strictEquals((rows(/TickedCounter/)).length, 1)
        // The props rows the stopped tick caused stay hidden after it's evicted.
        yield* press("Click", 2)
        yield* click(
          HtmlLocator.getByRole(root, "button", { name: "Everything" })
        )
        Assert.strictEquals((rows(/Tile/)).length, 0)
        yield* click(
          HtmlLocator.getByRole(root, "button", {
            name: "Start recording Ticked in Wall"
          })
        )
        Assert.strictEquals((rows(/Tile/)).length, 2)

        yield* select(/Tile/)
        yield* stopRecording(root, "Wall[w] and below")
        Assert.strictEquals((rows(/Wall|Tile/)).length, 0)
        yield* press("Tick wall", 2)
        yield* press("Click")
        Assert.strictEquals((rows(/ClickedCounter/)).length, 4)
        Assert.strictEquals((rows(/Wall|Tile/)).length, 0)

        // Time travel paints the wall as it was at an entry from before the stop.
        yield* select(/TickedCounter/)
        yield* click(
          HtmlLocator.getByRole(root, "button", { name: "Time travel" })
        )
        Assert.equals(
          Array.from(
            app.nextElementSibling!.querySelectorAll("[data-tile]"),
            (tile) => tile.textContent
          ),
          ["true", "false"]
        )
        Assert.equals(
          Array.from(
            app.querySelectorAll("[data-tile]"),
            (tile) => tile.textContent
          ),
          ["false", "true"]
        )
        yield* click(
          HtmlLocator.getByRole(root, "button", {
            name: "Resume the live page"
          })
        )
      }))

      // A reload in the same tab keeps the runtime choice.
      yield* Effect.scoped(Effect.gen(function*() {
        const { press, rows } = yield* session()
        yield* press("Tick wall")
        yield* press("Tick counter")
        Assert.strictEquals((rows(/Wall|Tile/)).length, 0)
        Assert.strictEquals((rows(/TickedCounter/)).length, 1)
      }))
    }))

  it.live("paints a stopped child at the shown update that mounted it, after it updated or a stopped update unmounted it", () =>
    Effect.gen(function*() {
      const ItemMessage = UiSchema.TaggedEnum({ Bumped: {} })
      const Item = Html.component({
        name: "Item",
        model: Schema.Number,
        message: ItemMessage
      }).make({
        init: () => 0,
        update: { Bumped: ($) => $.model + 1 },
        view: (h, model) =>
          h.div(
            h.output.attr("data-item", "").children(String(model)),
            h.button.on("click", ItemMessage.Bumped()).children("Bump")
          )
      })
      const ShelfMessage = UiSchema.TaggedEnum({ Added: {}, Removed: {} })
      const Shelf = Html.component({
        name: "Shelf",
        model: Schema.Boolean,
        message: ShelfMessage
      }).make({
        init: () => false,
        update: { Added: () => true, Removed: () => false },
        view: (h, added) =>
          h.main(
            h.button.on("click", ShelfMessage.Added()).children("Add"),
            h.button.on("click", ShelfMessage.Removed()).children("Remove"),
            added ? Item(h, { key: "i", props: {} }) : null
          )
      })
      const app = document.body.appendChild(document.createElement("div"))
      yield* Effect.addFinalizer(() => Effect.sync(() => app.remove()))
      yield* Layer.build(
        DevTools.layer({ exclude: [{ component: "Item" }, "Removed"] })
      ).pipe(
        Effect.flatMap((services) => BrowserHost.mountEffect(Shelf, {}, app).pipe(Effect.provide(services)))
      )
      yield* settle
      const root = overlay()
      yield* open(root)
      yield* click(HtmlLocator.getByRole(app, "button", { name: "Add" }))
      yield* click(HtmlLocator.getByRole(app, "button", { name: "Bump" }))
      yield* click(entry(root, /Update Added$/)[0]!)
      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Time travel" })
      )
      Assert.strictEquals(
        app.nextElementSibling?.querySelector("[data-item]")?.textContent,
        "0"
      )
      Assert.isNull(root.querySelector(".pause-note"))
      const resume = HtmlLocator.getByRole(root, "button", {
        name: "Resume the live page"
      })
      yield* click(resume)

      // Clear folds the bumped Item into the baseline, so its stopped unmount
      // has to apply there, or the next Item would be painted from it.
      yield* click(HtmlLocator.getByRole(root, "button", { name: "Clear" }))
      yield* click(HtmlLocator.getByRole(app, "button", { name: "Remove" }))
      yield* click(HtmlLocator.getByRole(app, "button", { name: "Add" }))
      yield* click(entry(root, /Update Added$/)[0]!)
      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Time travel" })
      )
      Assert.strictEquals(
        app.nextElementSibling?.querySelector("[data-item]")?.textContent,
        "0"
      )
      yield* click(resume)
    }).pipe(Effect.scoped))

  it.live("shows the page at an earlier entry beside the live tree, and Resume brings the live tree back", () =>
    Effect.gen(function*() {
      const { app, root } = yield* mount("closed")
      yield* open(root)
      yield* showActive(root)
      const copy = () =>
        app.nextElementSibling?.shadowRoot != null
          ? app.nextElementSibling
          : null
      const show = () => HtmlLocator.getByRole(root, "button", { name: "Time travel" })

      yield* selectClickedSave(root)
      yield* click(show())
      Assert.strictEquals(show().getAttribute("aria-pressed"), "true")
      Assert.match(
        text(root.querySelector(".paused-label")),
        /^Paused at #\d+$/
      )
      Assert.match(text(root.querySelector(".scrub")), /^Time travel\s*#\d+$/)
      Assert.strictEquals(app.style.getPropertyValue("display"), "none")
      Assert.strictEquals(
        Array.from(copy()!.querySelectorAll("p")).map((status) => status.textContent).join(),
        "Saving,Saving"
      )
      Assert.strictEquals(
        (HtmlLocator.queryAllByRole(copy() as HTMLElement, "button", {
          name: "Close n2",
          hidden: true
        })).length,
        1
      )
      Assert.strictEquals((HtmlLocator.queryAllByRole(app, "button", { name: "Close n2" })).length, 0)
      const note = root.querySelector(".pause-note")!
      Assert.includes(text(note.querySelector("summary")), "mount")
      Assert.equals(
        Array.from(note.querySelectorAll("li"), (node) => text(node)),
        ["/Workspace/Editor[n1]", "/Workspace/Editor[n2]"]
      )

      yield* click(oldest(root, /Update UpdatedDraft$/))
      Assert.strictEquals(
        document.querySelectorAll("[style*=not-allowed]").length,
        1
      )
      Assert.strictEquals(
        Array.from(copy()!.querySelectorAll("p")).map((status) => status.textContent).join(),
        "Saving,Dirty"
      )

      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Resume the live page" })
      )
      Assert.isNull(copy())
      Assert.isNull(root.querySelector(".paused"))
      Assert.strictEquals(app.style.getPropertyValue("display"), "")
    }))

  it.live("keeps the panel on the paused root, and drops the pause when that root unmounts", () =>
    Effect.gen(function*() {
      const { app, root, services } = yield* mount("closed")
      yield* open(root)
      yield* showActive(root)
      const copies = () => document.querySelectorAll("[style*=not-allowed]").length
      yield* selectClickedSave(root)
      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Time travel" })
      )
      Assert.strictEquals(app.style.getPropertyValue("display"), "none")

      const scope = yield* Scope.make()
      const other = yield* play("closed").pipe(
        Effect.provide(services),
        Scope.provide(scope)
      )
      yield* settle
      yield* click(oldest(root, /Update UpdatedDraft$/))
      Assert.strictEquals(app.style.getPropertyValue("display"), "none")
      Assert.strictEquals(other.style.getPropertyValue("display"), "")
      Assert.strictEquals(copies(), 1)

      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Resume the live page" })
      )
      Assert.strictEquals(app.style.getPropertyValue("display"), "")
      Assert.strictEquals(copies(), 0)

      yield* click(oldest(root, /Update UpdatedDraft$/))
      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Time travel" })
      )
      Assert.strictEquals(other.style.getPropertyValue("display"), "none")
      Assert.strictEquals(app.style.getPropertyValue("display"), "")
      Assert.strictEquals(copies(), 1)
      yield* Scope.close(scope, Exit.void)
      yield* settle
      Assert.strictEquals(copies(), 0)
      Assert.isNull(root.querySelector(".paused"))
    }))

  it.live("paints each instance's props past the buffer and notes feature slot fallbacks", () =>
    Effect.gen(function*() {
      const memory = MessageLog.makeMemory({ size: 500 })
      const services = yield* Layer.build(
        MessageLog.fanout([
          DevTools.layer({ size: 2 }),
          Layer.succeed(MessageLog.MessageLog, memory)
        ])
      )
      const app = document.body.appendChild(document.createElement("div"))
      yield* Effect.addFinalizer(() => Effect.sync(() => app.remove()))
      yield* BrowserHost.mountEffect(Pair, {}, app).pipe(
        Effect.provide(services)
      )
      yield* settle
      yield* click(HtmlLocator.getByRole(app, "button", { name: "Add" }))
      const changed = memory.entries().filter((entry) => entry._tag === "PropsChanged")
      Assert.equals(changed.map((entry) => entry.path), [
        "/Pair/Shown[a]",
        "/Pair/Shown[b]"
      ])
      Assert.strictEquals(memory.entries().at(-1), changed[1])

      const root = overlay()
      sized(root)
      yield* click(
        HtmlLocator.getByRole(root, "button", {
          name: "Open the Effect UI inspector"
        })
      )
      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Everything" })
      )
      yield* click(entry(root, new RegExp("^#" + changed[0].seq + " "))[0]!)
      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Time travel" })
      )
      const copy = app.nextElementSibling!
      Assert.notNull(copy.shadowRoot)
      Assert.strictEquals(
        Array.from(copy.querySelectorAll("span"), (node) => node.textContent)
          .join(),
        "1,0"
      )
      Assert.strictEquals(
        Array.from(app.querySelectorAll("span"), (node) => node.textContent)
          .join(),
        "1,1"
      )
      Assert.strictEquals(copy.querySelector("em")?.textContent, "fallback")
      Assert.strictEquals(app.querySelector("strong")?.textContent, "ready")
      const notes = Array.from(
        root.querySelectorAll<HTMLDetailsElement>("details.pause-note")
      )
      Assert.strictEquals(notes.length, 1)
      Assert.isFalse(notes[0].open)
      Assert.includes(text(notes[0].querySelector("summary")), "fallback")
      Assert.equals(
        Array.from(notes[0].querySelectorAll("li"), (node) => text(node)),
        ["/Pair"]
      )
    }))

  it.live("uses same-cause mount state without borrowing past a superseding parent update", () =>
    Effect.gen(function*() {
      let inits = 0
      const Row = Html.component({
        name: "Row",
        props: Schema.Struct({ n: Schema.Number }),
        model: Schema.Number,
        message: Schema.Never
      }).make({
        init: () => ++inits,
        update: ($) => $.model,
        view: (h, init) => h.li.children(`${h.props.n}:${init}`)
      })
      const TriggerMessage = UiSchema.TaggedEnum({ Clicked: {} })
      const TriggerEvents = UiSchema.TaggedEnum({ Set: { n: Schema.Number } })
      const Trigger = Html.component({
        name: "Trigger",
        model: Schema.Null,
        message: TriggerMessage,
        events: TriggerEvents
      }).make({
        init: () => null,
        update: {
          Clicked: ($) =>
            $.set(null).emit(TriggerEvents.Set({ n: 2 })).emit(
              TriggerEvents.Set({ n: 3 })
            )
        },
        view: (h) => h.button.on("click", TriggerMessage.Clicked()).children("Go")
      })
      const ListMessage = UiSchema.TaggedEnum({ Set: { n: Schema.Number } })
      const List = Html.component({
        name: "List",
        model: Schema.Number,
        message: ListMessage
      }).make({
        init: () => 0,
        update: { Set: (_, { n }) => n },
        view: (h, n) =>
          h.div(
            h.button.on("click", ListMessage.Set({ n: 1 })).children("One"),
            Trigger(h, {
              key: "t",
              onEmit: { Set: ({ n }) => ListMessage.Set({ n }) }
            }),
            h.ul(
              Row(h, { key: "a", props: { n: 0 } }),
              Row(h, { key: "b", props: { n: 0 } }),
              n >= 1 ? Row(h, { key: "one", props: { n: 1 } }) : null,
              n >= 2 ? Row(h, { key: "two", props: { n } }) : null
            )
          )
      })
      const memory = MessageLog.makeMemory({ size: 500 })
      const services = yield* Layer.build(
        MessageLog.fanout([
          DevTools.layer(),
          Layer.succeed(MessageLog.MessageLog, memory)
        ])
      )
      const app = document.body.appendChild(document.createElement("div"))
      yield* Effect.addFinalizer(() => Effect.sync(() => app.remove()))
      yield* BrowserHost.mountEffect(List, {}, app).pipe(
        Effect.provide(services)
      )
      yield* settle
      yield* click(HtmlLocator.getByRole(app, "button", { name: "One" }))
      yield* click(HtmlLocator.getByRole(app, "button", { name: "Go" }))

      const rowA = memory.entries().find((entry) => entry._tag === "Mounted" && entry.path === "/List/Row[a]")!
      const [one, first, second] = memory.entries().filter((entry) => entry._tag === "Update" && entry.path === "/List")
      const root = overlay()
      yield* open(root)
      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Everything" })
      )
      const items = () =>
        Array.from(
          app.nextElementSibling!.querySelectorAll("li"),
          (node) => node.textContent
        )
      const select = (seq: number) => click(entry(root, new RegExp("^#" + seq + " "))[0]!)

      yield* select(rowA.seq)
      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Time travel" })
      )
      Assert.isNull(root.querySelector(".pause-note"))
      Assert.equals(items(), ["0:1", "0:2"])

      yield* select(one.seq)
      Assert.isNull(root.querySelector(".pause-note"))
      Assert.equals(items(), ["0:1", "0:2", "1:3"])

      yield* select(first.seq)
      Assert.equals(items(), ["0:1", "0:2", "1:3", "2:5"])
      const note = root.querySelector<HTMLDetailsElement>("details.pause-note")!
      Assert.notNull(note)
      Assert.isFalse(note.open)
      Assert.includes(
        text(note.querySelector("summary")),
        "1 instance shown from init"
      )
      Assert.equals(
        Array.from(note.querySelectorAll("li"), (node) => text(node)),
        ["/List/Row[two]"]
      )

      yield* select(second.seq)
      Assert.isNull(root.querySelector(".pause-note"))
      Assert.equals(items(), ["0:1", "0:2", "1:3", "3:4"])
    }))

  it.live("finds Editor[n2]'s Save, follows it to its interruption and back", () =>
    Effect.gen(function*() {
      const { memory, root } = yield* mount("interrupted")
      yield* open(root)
      yield* showActive(root)

      Assert.strictEquals(status(root, "Editor[n1]"), "1 ended")
      Assert.strictEquals(status(root, "Editor[n2]"), "1 interrupted, unmounted")
      Assert.notNull(
        instance(root, "Editor[n2]").querySelector(".status .tone-bad")
      )
      Assert.isNull(
        instance(root, "Editor[n1]").querySelector(".status .tone-bad")
      )

      const rows = () => Array.from(root.querySelectorAll(".row")).map((row) => row.getAttribute("data-tag"))
      Assert.notContains(rows(), "SubscriptionStarted")
      Assert.contains(rows(), "CommandStarted")
      Assert.contains(rows(), "Update")
      Assert.match(
        text(root.querySelector(".hidden-note")),
        /^\d+ lifecycle entries hidden\. Show them$/
      )
      yield* click(root.querySelector(".hidden-note button")!)
      Assert.strictEquals(
        HtmlLocator.getByRole(root, "button", { name: "Everything" })
          .getAttribute("aria-pressed"),
        "true"
      )
      Assert.contains(rows(), "SubscriptionStarted")
      Assert.isNull(root.querySelector(".hidden-note"))

      yield* selectClickedSave(root)
      yield* click(instance(root, "Editor[n2]"))
      Assert.strictEquals(
        instance(root, "Editor[n2]").getAttribute("aria-pressed"),
        "false"
      )
      Assert.strictEquals(
        instance(root, "Editor[n2]").getAttribute("aria-current"),
        "true"
      )
      Assert.isNull(instance(root, "Editor[n1]").getAttribute("aria-current"))
      yield* click(instance(root, "Editor[n2]"))
      Assert.strictEquals(
        instance(root, "Editor[n2]").getAttribute("aria-pressed"),
        "true"
      )

      Assert.strictEquals(headline(root), "ClickedSave")
      Assert.match(subtitle(root), /^Update #\d+, \d+ ms after start$/)
      Assert.strictEquals(
        text(root.querySelector(".crumbs")),
        "Workspace/Editor[n2]"
      )
      const chain = steps(root)
      Assert.equals(chain.map((step) => step.kind), [
        "Source",
        "Entry",
        "Command 0",
        "Started",
        "End"
      ])
      Assert.strictEquals(chain[0].what, "\"click\" event")
      Assert.strictEquals(chain[1].what, "ClickedSave this entry")
      Assert.strictEquals(chain[2].what, "Issued notes/SaveNote")
      Assert.strictEquals(
        chain[2].args,
        "{ noteId: \"n2\", text: \"Follow the command\", token: redacted }"
      )
      Assert.match(chain[3].what, /^Started #\d+$/)
      Assert.match(
        chain[4].what,
        /^Interrupted after \d+ ms #\d+ by PressedEscape #\d+$/
      )
      Assert.isTrue(chain[4].step.classList.contains("step-bad"))
      const clickedSave = subtitle(root)
      yield* commonChecks(root)

      yield* follow(root, "End", ".cause button.ref")
      Assert.strictEquals(headline(root), "PressedEscape")
      Assert.strictEquals(
        text(root.querySelector(".crumbs")),
        "Workspace/Editor[n2]"
      )
      Assert.match(
        step(root, "Command 0").what,
        /^Interrupt notes\/SaveNote \{"noteId":"n2"\}, stopped #\d+$/
      )
      const source = step(root, "Source")
      Assert.match(
        source.what,
        /^Subscription effect\/ui\/html\/document \["keydown"\] #\d+$/
      )
      yield* click(source.step.querySelector("button.ref")!)
      Assert.includes(headline(root), "SubscriptionStarted")
      Assert.strictEquals(
        text(root.querySelector(".crumbs")),
        "Workspace/Editor[n2]"
      )

      yield* click(instance(root, "Editor[n2]"))
      yield* click(HtmlLocator.getByRole(root, "button", { name: "Commands" }))
      yield* click(oldest(root, /notes\/SaveNote interrupted$/))
      Assert.isTrue(step(root, "End").step.classList.contains("step-bad"))
      yield* follow(root, "Entry")
      Assert.strictEquals(subtitle(root), clickedSave)

      yield* tab(root, /Lifecycle/)
      const [, path, mounted, unmounted] = lifecycle(root, "instance")
      Assert.strictEquals(path, "/Workspace/Editor[n2]")
      Assert.match(mounted, /^mounted #\d+$/)
      Assert.match(unmounted, /^unmounted #\d+ by ClickedClose$/)
      Assert.match(
        lifecycle(root, "command")[3],
        /^interrupted after \d+ ms #\d+$/
      )
      Assert.match(
        lifecycle(root, "subscription")[3],
        /^closed by unmount #\d+$/
      )

      const count = text(root.querySelector(".bar .count"))
      const followLatest = HtmlLocator.getByRole(root, "button", {
        name: "Follow latest"
      })
      Assert.strictEquals(followLatest.getAttribute("aria-pressed"), "false")
      yield* click(followLatest)
      Assert.strictEquals(followLatest.getAttribute("aria-pressed"), "true")
      Assert.strictEquals(headline(root), "Unmounted")
      Assert.strictEquals(text(root.querySelector(".bar .count")), count)
      Assert.notIncludes(root.textContent, "DevToolsOverlay")
      Assert.isFalse(
        memory.entries().some((entry) => "path" in entry && entry.path.includes("DevToolsOverlay"))
      )
    }))

  it.live("reads the other captures as unmount, switch and still running", () =>
    Effect.gen(function*() {
      yield* Effect.scoped(Effect.gen(function*() {
        const { root } = yield* mount("closed")
        yield* open(root)
        yield* showActive(root)
        Assert.strictEquals(
          status(root, "Editor[n2]"),
          "1 interrupted (unmount), unmounted"
        )
        yield* selectClickedSave(root)
        Assert.match(
          step(root, "End").what,
          /^Interrupted \(unmount\) after \d+ ms #\d+ by ClickedClose #\d+$/
        )
        yield* commonChecks(root)
      }))

      yield* Effect.scoped(Effect.gen(function*() {
        const { root } = yield* mount("switched")
        yield* open(root)
        yield* showActive(root)
        Assert.strictEquals(
          status(root, "Editor[n2]"),
          "1 interrupted (switch), 1 running"
        )
        Assert.notNull(
          instance(root, "Editor[n2]").querySelector(".status .tone-open")
        )
        yield* selectClickedSave(root)
        Assert.match(
          step(root, "End").what,
          /^Interrupted \(switch\) after \d+ ms #\d+ by ClickedSave #\d+$/
        )
        yield* commonChecks(root)
      }))

      yield* Effect.scoped(Effect.gen(function*() {
        const { root } = yield* mount("open")
        yield* open(root)
        yield* showActive(root)
        Assert.strictEquals(status(root, "Editor[n1]"), "1 ended")
        Assert.strictEquals(status(root, "Editor[n2]"), "1 running")
        const running = Array.from(root.querySelectorAll(".row")).filter((
          row
        ) => text(row.querySelector(".label")) === "notes/SaveNote running")
        Assert.strictEquals(running.length, 1)
        Assert.isTrue(
          running[0].querySelector(".mark")!.matches(
            "[data-mark=start].tone-open"
          )
        )
        yield* selectClickedSave(root)
        Assert.match(step(root, "Started").what, /^Started #\d+$/)
        const end = step(root, "Running")
        Assert.match(end.what, /^Still running since #\d+, no end logged yet$/)
        Assert.isTrue(end.step.classList.contains("step-open"))
        Assert.isFalse(steps(root).some((step) => step.kind === "End"))
        yield* commonChecks(root)
        yield* tab(root, /Lifecycle/)
        Assert.strictEquals(lifecycle(root, "command")[3], "running")
        Assert.notIncludes(text(root.querySelector(".life")), "interrupt")
      }))
    }))

  it.live("keeps a remounted instance apart from the one it replaced", () =>
    Effect.gen(function*() {
      const LeafMessage = UiSchema.TaggedEnum({ Pinged: {} })
      const Leaf = Html.component({
        name: "Leaf",
        model: Schema.Null,
        message: LeafMessage
      }).make({
        init: () => null,
        update: { Pinged: ($) => $.model },
        view: (h) => h.button.on("click", LeafMessage.Pinged()).children("Ping")
      })
      const Pane = Html.component({
        name: "Pane",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.div(Leaf(h, { key: "l" }))
      })
      const HostMessage = UiSchema.TaggedEnum({ Toggled: {} })
      const Host = Html.component({
        name: "Host",
        model: Schema.Boolean,
        message: HostMessage
      }).make({
        init: () => true,
        update: { Toggled: ($) => !$.model },
        view: (h, on) =>
          h.main(
            h.button.on("click", HostMessage.Toggled()).children("Toggle"),
            on ? Pane(h, { key: "p" }) : null
          )
      })
      yield* Effect.scoped(Effect.gen(function*() {
        const app = document.body.appendChild(document.createElement("div"))
        yield* Effect.addFinalizer(() => Effect.sync(() => app.remove()))
        yield* Layer.build(DevTools.layer()).pipe(
          Effect.flatMap((services) =>
            BrowserHost.mountEffect(Host, {}, app).pipe(
              Effect.provide(services)
            )
          )
        )
        yield* settle
        const root = overlay()
        yield* open(root)
        const ping = () => HtmlLocator.getByRole(app, "button", { name: "Ping" })
        const toggle = HtmlLocator.getByRole(app, "button", { name: "Toggle" })
        yield* click(ping())
        yield* click(toggle)
        yield* click(toggle)
        yield* click(ping())
        yield* click(entry(root, /Pinged/)[0])

        const rows = () =>
          Array.from(root.querySelectorAll(".iitem"), (item) =>
            [
              item.querySelector(".irow")!.getAttribute("data-instance"),
              item.querySelector(".chev")?.getAttribute("aria-expanded") ??
                "-",
              text(item.querySelector(".status"))
            ].filter(Boolean).join(" "))
        Assert.equals(rows(), [
          "Host true",
          "Pane[p] false",
          "Pane[p] true",
          "Leaf[l] -"
        ])
        yield* click(root.querySelectorAll(".iitem .chev")[1]!)
        Assert.equals(rows().slice(-4), [
          "Pane[p] true",
          "Leaf[l] - unmounted",
          "Pane[p] true",
          "Leaf[l] -"
        ])

        yield* showActive(root)
        yield* click(
          HtmlLocator.getByRole(root, "button", { name: /^Browse all/ })
        )
        Assert.equals(rows(), [
          "Host true",
          "Pane[p] false",
          "Pane[p] true",
          "Leaf[l] -"
        ])

        yield* click(root.querySelector(".crumbs .crumb")!)
        Assert.strictEquals(entry(root, /Pinged/).length, 2)
        yield* click(Array.from(root.querySelectorAll(".iitem .irow")).at(-1)!)
        Assert.strictEquals(entry(root, /Pinged/).length, 1)
      }))
    }))

  it.live("collapses Model branches and counts the changes hidden inside them", () =>
    Effect.gen(function*() {
      const Message = UiSchema.TaggedEnum({ Typed: {}, Replaced: {} })
      const Form = Html.component({
        name: "Form",
        model: Schema.Struct({
          form: Schema.Struct({
            name: Schema.Struct({ value: Schema.String })
          }),
          lists: Schema.Record(Schema.String, Schema.Array(Schema.Number))
        }),
        message: Message
      }).make({
        init: () => ({ form: { name: { value: "" } }, lists: { old: [1] } }),
        update: {
          Typed: ($) => $.set({ ...$.model, form: { name: { value: "Ada" } } }),
          Replaced: ($) => $.set({ ...$.model, lists: { fresh: [2, 3] } })
        },
        view: (h) =>
          h.div.children(
            h.button.on("click", Message.Typed()).children("Type"),
            h.button.on("click", Message.Replaced()).children("Replace")
          )
      })
      const app = document.body.appendChild(document.createElement("div"))
      yield* Effect.addFinalizer(() => Effect.sync(() => app.remove()))
      yield* Layer.build(DevTools.layer()).pipe(
        Effect.flatMap((services) => BrowserHost.mountEffect(Form, {}, app).pipe(Effect.provide(services)))
      )
      yield* settle
      yield* click(HtmlLocator.getByRole(app, "button", { name: "Type" }))
      const root = overlay()
      yield* open(root)
      yield* click(oldest(root, /Update Typed$/))

      const toggle = (name: string) => HtmlLocator.getByRole(root, "button", { name })
      Assert.isNull(root.querySelector(".tree .tl[data-change]"))
      Assert.strictEquals(
        toggle("form, 1 change").getAttribute("aria-expanded"),
        "false"
      )
      Assert.strictEquals(
        text(toggle("form, 1 change").closest(".tl")),
        "▸form{ name } 1 change"
      )
      Assert.strictEquals(text(toggle("lists").closest(".tl")), "▸lists{ old }")

      yield* click(toggle("form, 1 change"))
      Assert.strictEquals(toggle("form").getAttribute("aria-expanded"), "true")
      yield* click(toggle("name, 1 change"))
      Assert.strictEquals(
        text(root.querySelector(".tree .tl[data-change=changed]")),
        "value\"\" → \"Ada\""
      )

      yield* click(HtmlLocator.getByRole(app, "button", { name: "Replace" }))
      yield* click(oldest(root, /Update Replaced$/))
      Assert.strictEquals(toggle("name").getAttribute("aria-expanded"), "true")

      yield* click(toggle("lists, 2 changes"))
      const rows = () => Array.from(root.querySelectorAll(".tree .tl"), (row) => text(row))
      const lists = () => rows().slice(rows().indexOf("▾lists{"))
      Assert.equals(lists(), [
        "▾lists{",
        "▸fresh[ 2 items ] added",
        "▸old[ 1 item ] removed",
        "}"
      ])
      yield* click(toggle("fresh, added"))
      Assert.equals(lists(), [
        "▾lists{",
        "▾fresh[ added",
        "02",
        "13",
        "]",
        "▸old[ 1 item ] removed",
        "}"
      ])
      yield* click(toggle("fresh, added"))
      yield* click(toggle("old, removed"))
      Assert.equals(lists(), [
        "▾lists{",
        "▸fresh[ 2 items ] added",
        "▾old[ removed",
        "01",
        "]",
        "}"
      ])
    }))

  it.live("reads a run whose defect failed its instance as failed, not running", () =>
    Effect.gen(function*() {
      const Upload = Command.make(
        "files/Upload",
        { args: {} },
        () => Effect.die("disk full")
      )
      const UploaderMessage = UiSchema.TaggedEnum({ ClickedUpload: {} })
      const Uploader = Html.component({
        name: "Uploader",
        model: Schema.Struct({}),
        message: UploaderMessage
      }).make({
        init: () => ({}),
        update: { ClickedUpload: ($) => $.run(Upload.make()) },
        view: (h) =>
          h.button.on("click", UploaderMessage.ClickedUpload()).children(
            "Upload"
          )
      })
      const Page = Html.component({
        name: "Page",
        model: Schema.Struct({}),
        message: Schema.Never
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.main(Uploader(h, { key: "uploader", props: {} }))
      })
      const app = document.body.appendChild(document.createElement("div"))
      yield* Effect.addFinalizer(() => Effect.sync(() => app.remove()))
      yield* Layer.build(DevTools.layer()).pipe(
        Effect.flatMap((services) => BrowserHost.mountEffect(Page, {}, app).pipe(Effect.provide(services)))
      )
      yield* settle
      HtmlLocator.click(
        HtmlLocator.getByRole(app, "button", { name: "Upload" })
      )
      yield* wait(30)
      const root = overlay()
      Assert.strictEquals(
        text(root.querySelector(".launch .alert")),
        "1 failure"
      )
      yield* open(root)
      yield* showActive(root)

      Assert.strictEquals(
        status(root, "Uploader[uploader]"),
        "1 failed, unmounted"
      )
      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Close the inspector" })
      )
      Assert.isNull(root.querySelector(".launch .alert"))
      yield* open(root)
      yield* click(instance(root, "Uploader[uploader]"))
      yield* click(oldest(root, /Update ClickedUpload$/))
      const end = step(root, "End")
      Assert.match(
        end.what,
        /^Failed in command( after \d+ ms)? #\d+, which failed its instance$/
      )
      Assert.isTrue(end.step.classList.contains("step-bad"))
      Assert.isFalse(steps(root).some((step) => step.kind === "Running"))
      yield* tab(root, /Lifecycle/)
      const run = lifecycle(root, "command")
      Assert.strictEquals(run[1], "files/Upload")
      Assert.match(run[2], /^issued #\d+, started #\d+$/)
      Assert.match(run[3], /^failed( after \d+ ms)? #\d+$/)

      yield* follow(root, "End")
      Assert.strictEquals(headline(root), "Failed command files/Upload")
      Assert.isFalse(step(root, "End").step.classList.contains("step-this"))
      Assert.strictEquals(
        step(root, "Entry").what.replace(/ #\d+$/, ""),
        "ClickedUpload"
      )
    }))

  it.live("credits each interrupt with the run of its own group", () =>
    Effect.gen(function*() {
      const Message = UiSchema.TaggedEnum({ Escaped: {}, Saved: {} })
      const Save = Command.make("test/Save", {
        args: { id: Schema.String },
        group: ["id"]
      }, () => Effect.never)
      const save = (id: string) => Save.make({ id }).pipe(Command.map(() => Message.Saved()))
      const Editor = Html.component({
        name: "Editor",
        model: Schema.Null,
        message: Message
      }).make({
        init: ($) => $.set(null).run(save("a")).run(save("b")),
        update: {
          Escaped: ($) =>
            $.set($.model).run(Command.interrupt(Save, { id: "b" })).run(
              Command.interrupt(Save, { id: "a" })
            ),
          Saved: ($) => $.model
        },
        view: (h) => h.button.on("click", Message.Escaped()).children("Escape")
      })
      const app = document.body.appendChild(document.createElement("div"))
      yield* Effect.addFinalizer(() => Effect.sync(() => app.remove()))
      yield* Layer.build(DevTools.layer()).pipe(
        Effect.flatMap((services) =>
          BrowserHost.mountEffect(Editor, {}, app).pipe(
            Effect.provide(services)
          )
        )
      )
      yield* settle
      yield* click(HtmlLocator.getByRole(app, "button", { name: "Escape" }))
      const root = overlay()
      yield* open(root)
      yield* click(oldest(root, /Update Escaped$/))
      Assert.strictEquals(step(root, "Entry").what, "Escaped this entry")
      const stopped = (kind: string) => step(root, kind).what.match(/stopped (#\d+)$/)?.[1]
      Assert.defined(stopped("Command 0"))
      Assert.defined(stopped("Command 1"))
      Assert.notStrictEquals(stopped("Command 0"), stopped("Command 1"))
      yield* follow(root, "Command 0")
      Assert.strictEquals(step(root, "Command 1").args, "{ id: \"b\" }")
      yield* click(oldest(root, /Update Escaped$/))
      yield* follow(root, "Command 1")
      Assert.strictEquals(step(root, "Command 0").args, "{ id: \"a\" }")
    }))

  it.live("keeps a key pressed in the overlay from the app's document listeners", () =>
    Effect.gen(function*() {
      const { memory, root } = yield* mount("open")
      yield* open(root)
      yield* showActive(root)
      yield* selectClickedSave(root)
      yield* tab(root, /Raw/)
      const copy = HtmlLocator.getByRole(root, "button", { name: "Copy frame" })
      copy.focus()
      const view = root.ownerDocument.defaultView!
      copy.dispatchEvent(
        new view.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          composed: true
        })
      )
      yield* wait(30)
      const interrupted = () =>
        memory.entries().filter((entry) => entry._tag === "CommandInterrupted")
          .length
      Assert.strictEquals(interrupted(), 0)
      Assert.includes(text(instance(root, "Editor[n2]")), "1 running")

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
      yield* wait(30)
      Assert.strictEquals(interrupted(), 1)
    }))

  it.live("handles evicted entries in the causal chain and Model diff", () =>
    Effect.gen(function*() {
      const { root } = yield* mount("interrupted", 7)
      yield* open(root)
      yield* click(HtmlLocator.getByRole(root, "button", { name: "Commands" }))
      yield* click(entry(root, /notes\/SaveNote interrupted$/)[0]!)
      const issuedBy = step(root, "Link", /^Issued by/)
      Assert.notNull(issuedBy.step.querySelector(".ref.outside"))
      Assert.isNull(issuedBy.step.querySelector("button.ref"))
      yield* click(
        step(root, "Link", /^Caused by/).step.querySelector("button.ref")!
      )
      Assert.strictEquals(headline(root), "PressedEscape")
      const saved = oldest(root, /Update SucceededSaveNote$/)
      yield* click(saved)
      Assert.includes(
        text(HtmlLocator.getByRole(root, "tab", { name: /Model/ })),
        "no diff"
      )
      Assert.match(
        text(root.querySelector(".pane.model .note")),
        /^Changed since #\d+, which is outside the buffer$/
      )
      Assert.isNull(root.querySelector(".tree .tl[data-change]"))
    }))

  it.live("moves between corners with arrow keys and the corner picker, and remembers the corner", () =>
    Effect.gen(function*() {
      const frame = () =>
        document.querySelector<HTMLIFrameElement>(
          "iframe[data-effect-ui-devtools]"
        )!
      const press = Effect.fnUntraced(function*(element: Element, key: string) {
        const view = element.ownerDocument.defaultView!
        element.dispatchEvent(
          new view.KeyboardEvent("keydown", {
            key,
            bubbles: true,
            composed: true,
            cancelable: true
          })
        )
        yield* settle
      })
      yield* Effect.scoped(Effect.gen(function*() {
        const { root } = yield* mount("open")
        const doc = root.ownerDocument.documentElement
        Assert.strictEquals(doc.getAttribute("data-position"), "BottomRight")

        const launcher = HtmlLocator.getByRole(root, "button", {
          name: "Open the Effect UI inspector"
        })
        yield* press(launcher, "ArrowLeft")
        Assert.strictEquals(doc.getAttribute("data-position"), "BottomLeft")
        Assert.strictEquals(frame().style.left, "12px")
        Assert.strictEquals(frame().style.bottom, "12px")
        Assert.isNull(root.querySelector(".panel"))

        yield* press(launcher, "ArrowUp")
        Assert.strictEquals(doc.getAttribute("data-position"), "TopLeft")
        Assert.strictEquals(frame().style.top, "12px")
        Assert.strictEquals(frame().style.left, "12px")

        yield* open(root)
        yield* click(
          HtmlLocator.getByRole(root, "button", {
            name: "Move inspector to another corner"
          })
        )
        yield* click(
          HtmlLocator.getByRole(root, "button", { name: "Top right" })
        )
        Assert.strictEquals(doc.getAttribute("data-position"), "TopRight")
        Assert.strictEquals(frame().style.top, "12px")
        Assert.strictEquals(frame().style.right, "12px")
        Assert.isNull(root.querySelector(".corner-menu"))
      }))

      yield* Effect.scoped(Effect.gen(function*() {
        const services = yield* Layer.build(DevTools.layer())
        yield* play("open").pipe(Effect.provide(services))
        yield* settle
        Assert.strictEquals(
          overlay().ownerDocument.documentElement.getAttribute("data-position"),
          "TopRight"
        )
      }))
    }))

  it.live("leaves the app's Model and DOM as they are", () =>
    Effect.gen(function*() {
      const models = (entries: ReadonlyArray<MessageLog.Wire>) => {
        const paths: { [path: string]: Array<unknown> } = {}
        for (const entry of entries) {
          if (entry._tag === "Update") {
            ;(paths[entry.path] ??= []).push([entry.message, entry.model])
          }
        }
        return paths
      }
      const encoder = MessageLog.makeEncoder()
      for (
        const capture of ["interrupted", "open", "closed", "switched"] as const
      ) {
        const without = yield* Effect.scoped(Effect.gen(function*() {
          const memory = MessageLog.makeMemory({ size: 500 })
          const app = yield* play(capture).pipe(
            Effect.provideService(MessageLog.MessageLog, memory)
          )
          return {
            html: app.innerHTML,
            models: models(
              memory.entries().map((entry) => encoder.encode(entry))
            )
          }
        }))
        const within = yield* Effect.scoped(Effect.gen(function*() {
          const { app, memory } = yield* mount(capture)
          return {
            html: app.innerHTML,
            models: models(
              memory.entries().map((entry) => encoder.encode(entry))
            )
          }
        }))
        Assert.strictEquals(within.html, without.html)
        Assert.equals(within.models, without.models)
        Assert.isNull(document.querySelector("[data-effect-ui-devtools]"))
      }
    }))

  it.live("shows declared payload fields on rows and filters across instances when clicked", () =>
    Effect.gen(function*() {
      yield* Layer.build(
        DevTools.layer({ fields: ["commandId", "secret"] })
      ).pipe(
        Effect.flatMap((services) => playTwoWrites().pipe(Effect.provide(services)))
      )
      yield* settle
      const root = overlay()
      yield* open(root)
      const cmd = (id: string) => HtmlLocator.queryAllByRole(root, "button", { name: new RegExp(id) })

      Assert.notIncludes(root.textContent, secret)
      Assert.strictEquals(cmd("cmd-1").length, 4)

      yield* showActive(root)
      yield* click(instance(root, "Feed[a]"))
      Assert.equals(
        new Set(Array.from(root.querySelectorAll(".row .who"), text)),
        new Set(["Feed[a]"])
      )
      yield* click(cmd("cmd-1")[0]!)

      const rows = Array.from(root.querySelectorAll(".row"))
      Assert.strictEquals(rows.length, 4)
      Assert.equals(
        new Set(rows.map((row) => text(row.querySelector(".who")))),
        new Set(["Board", "Feed[a]", "Feed[b]"])
      )
      Assert.strictEquals(cmd("cmd-2").length, 0)

      yield* click(
        cmd("commandId.*cmd-1").find((node) => !node.closest(".row"))!
      )
      Assert.strictEquals(cmd("cmd-2").length, 4)
    }))

  it.live("picks a page element to scope its instance without reaching the app, and cancels picking with Escape", () =>
    Effect.gen(function*() {
      const { app, memory, root } = yield* mount("open")
      sized(root)
      const updates = () => memory.entries().filter((entry) => entry._tag === "Update").length
      const pickButton = () =>
        HtmlLocator.getByRole(root, "button", {
          name: /pick/i
        }) as HTMLButtonElement

      // Escape inside the overlay iframe cancels picking started from the launcher.
      yield* click(pickButton())
      Assert.strictEquals(pickButton().getAttribute("aria-pressed"), "true")
      const view = root.ownerDocument.defaultView!
      pickButton().dispatchEvent(
        new view.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          composed: true,
          cancelable: true
        })
      )
      yield* settle
      Assert.strictEquals(pickButton().getAttribute("aria-pressed"), "false")
      Assert.isNull(root.querySelector(".panel"))

      // An entry selected before picking gives way to the picked instance's.
      yield* click(
        HtmlLocator.getByRole(root, "button", {
          name: "Open the Effect UI inspector"
        })
      )
      yield* click(oldest(root, /Mounted/))
      Assert.strictEquals(text(root.querySelector(".crumbs")), "Workspace")

      const before = updates()
      const saveN1 = HtmlLocator.getByRole(app, "button", { name: "Save n1" })
      yield* click(pickButton())
      yield* click(saveN1)
      Assert.strictEquals(updates(), before)
      Assert.notNull(root.querySelector(".panel"))
      Assert.strictEquals(pickButton().getAttribute("aria-pressed"), "false")
      Assert.strictEquals(
        instance(root, "Editor[n1]").getAttribute("aria-pressed"),
        "true"
      )
      Assert.strictEquals(
        text(root.querySelector(".crumbs")),
        "Workspace/Editor[n1]"
      )

      // Escape on the host document also cancels picking without reaching the app.
      yield* click(pickButton())
      Assert.strictEquals(pickButton().getAttribute("aria-pressed"), "true")
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true
        })
      )
      yield* settle
      Assert.strictEquals(pickButton().getAttribute("aria-pressed"), "false")
      Assert.strictEquals(updates(), before)

      yield* click(oldest(root, /Mounted$/))
      yield* click(
        HtmlLocator.getByRole(root, "button", { name: "Time travel" })
      )
      Assert.isTrue(pickButton().disabled)
    }))

  it.live("keeps the pick outline on the element under the pointer when the page scrolls", () =>
    Effect.gen(function*() {
      const { app, root } = yield* mount("open")
      const saveN1 = HtmlLocator.getByRole(app, "button", { name: "Save n1" })
      const saveN2 = HtmlLocator.getByRole(app, "button", { name: "Save n2" })
      let scrolled = 0
      const tops = new Map([[saveN1, 100], [saveN2, 140]])
      for (const [button, top] of tops) {
        button.getBoundingClientRect = () => new DOMRect(0, top - scrolled, 80, 30)
      }
      const under = (y: number) =>
        Array.from(tops).find(([, top]) => y >= top - scrolled && y < top - scrolled + 30)?.[0] ?? null
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: (_x: number, y: number) => under(y)
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => delete (document as any).elementFromPoint))
      const box = () =>
        document.querySelector<HTMLElement>(
          "[data-effect-ui-devtools-highlight]"
        )
      const move = (target: Element) =>
        target.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 10,
            clientY: 110
          })
        )

      yield* click(HtmlLocator.getByRole(root, "button", { name: /pick/i }))
      move(saveN1)
      Assert.strictEquals(box()?.style.top, "100px")
      Assert.strictEquals(text(box()), "/Workspace/Editor[n1]")

      // The row moves up under the pointer: still Save n1, at its new place.
      scrolled = 5
      move(saveN1)
      Assert.strictEquals(box()?.style.top, "95px")

      // Scrolled further with the pointer still, Save n2 is now under it.
      scrolled = 40
      app.dispatchEvent(new Event("scroll"))
      Assert.strictEquals(box()?.style.top, "100px")
      Assert.strictEquals(text(box()), "/Workspace/Editor[n2]")
    }).pipe(Effect.scoped))

  it.live("follows the newest root again when the picked root unmounts", () =>
    Effect.gen(function*() {
      localStorage.clear()
      const services = yield* Layer.build(DevTools.layer())
      const first = yield* Scope.make()
      const a = yield* play("open").pipe(
        Effect.provide(services),
        Scope.provide(first)
      )
      yield* settle
      const root = overlay()
      sized(root)
      yield* click(HtmlLocator.getByRole(root, "button", { name: /pick/i }))
      yield* click(HtmlLocator.getByRole(a, "button", { name: "Save n1" }))
      Assert.strictEquals(
        instance(root, "Editor[n1]").getAttribute("aria-pressed"),
        "true"
      )

      yield* Scope.close(first, Exit.void)
      yield* play("open").pipe(Effect.provide(services))
      yield* settle
      // The timeline is the new root's, which has no Unmounted entry, and unscoped.
      Assert.strictEquals((HtmlLocator.queryAllByRole(root, "button", { name: /Unmounted/ })).length, 0)
      Assert.strictEquals(
        instance(root, "Editor[n1]").getAttribute("aria-pressed"),
        "false"
      )
    }).pipe(Effect.scoped))
})
