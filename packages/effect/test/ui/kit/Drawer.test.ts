import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { type Component, type Mount, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Dialog, Drawer, type DrawerEvents, type DrawerProps, DrawerProvider } from "effect/ui/kit"
import { Locator, Scene, TestHost } from "effect/ui/testing"

type Parts = Component.Headless.Parts<typeof Drawer>
type H = View.Helper<never, DrawerProps> & View.Tags<Html.Elements, never>

const standIn = {
  elements: Html,
  view: (drawer: Parts, h: H) =>
    h.div(
      drawer.swipeArea({
        element: h.div.class("area").attr("style", "z-index:1")
      }),
      drawer.backdrop(h.div.class("backdrop").attr("data-swiping", "x")),
      drawer.viewport(h.div.class("viewport")).children(
        drawer.popup(
          h.div.class("popup")
            .attrs({
              "data-swiping": "x",
              "data-swipe-direction": "sideways",
              "data-nested-drawer-open": "x",
              style: "color:red"
            })
        ).children(drawer.content(h.div.class("content")))
      )
    )
}

const popup = Locator.attr("class", "popup")
const area = Locator.attr("class", "area")

type Track = Mount.Issued<unknown, never, never, unknown>
type Rendered = { readonly get: (locator: Locator.Locator) => Locator.Node }
const trackedOn = (locator: Locator.Locator) => (scene: Rendered): Track =>
  (scene.get(locator) as unknown as View.Element<unknown>).owned?.find((
    layer
  ) => layer.mount !== undefined)
    ?.mount as unknown as Track
const tracked = trackedOn(popup)
const trackedArea = trackedOn(area)
const argsOf = (mount: Track) => mount.args as Record<string, unknown>
const sent = (tag: string, fields: object = {}) => ({ _tag: tag, ...fields }) as never

const release = (fields: object) =>
  sent("ReleasedSwipe", {
    direction: "down",
    caught: 0,
    deltaX: 0,
    deltaY: 0,
    velocityX: 0,
    velocityY: 0,
    releaseVelocityX: 0,
    releaseVelocityY: 0,
    width: 300,
    height: 200,
    reversed: false,
    ...fields
  })

const swiped = { _tag: "RequestedClose", reason: "swipe" } as DrawerEvents

const opened = {
  _tag: "RequestedOpen",
  triggerId: null,
  reason: "swipe"
} as DrawerEvents
const snapped = (snapPoint: number | string) => ({ _tag: "Snapped", snapPoint }) as DrawerEvents
const measured = sent("Measured", { height: 800, viewport: 800, fontSize: 16 })

const openedByArea = Effect.gen(function*() {
  const scene = yield* Scene.make(Drawer, { open: false }, standIn)
  scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
    .mounted(
      trackedArea(scene),
      sent("StartedAreaSwipe", { key: argsOf(trackedArea(scene)).key })
    )
    .emitted(opened)
    .props({ open: true })
  return scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
})

describe("Drawer", () => {
  it.effect("decides from a release's distance, speed, direction and reversal whether to dismiss or settle", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Drawer, { open: true }, standIn)
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
        .mounted(tracked(scene), sent("StartedSwipe"))
      assert.strictEqual(scene.get(popup).attrs?.["data-swiping"], "")
      for (
        const settled of [
          release({ deltaY: 50, velocityY: 0.1, releaseVelocityY: 0.1 }),
          release({
            deltaY: 30,
            velocityY: 1,
            releaseVelocityY: 1,
            reversed: true
          }),
          release({ direction: null, deltaY: -12, velocityY: -1 })
        ]
      ) {
        scene.mounted(tracked(scene), settled)
        assert.deepStrictEqual(scene.current.emitted, [])
      }
      scene.mounted(tracked(scene), release({ deltaY: 30, velocityY: 0.5 }))
        .emitted(swiped)
      scene.mounted(tracked(scene), sent("StartedSwipe"))
      scene.mounted(tracked(scene), release({ deltaY: 150, velocityY: 0.3 }))
        .emitted(swiped)
      assert.isUndefined(scene.get(popup).attrs?.["data-swiping"])
    }))

  it.effect("dismisses to the left, the right and up", () =>
    Effect.gen(function*() {
      const cases = [
        ["left", { deltaX: -200 }, { deltaX: -100 }],
        ["right", { deltaX: 200 }, { deltaX: 100 }],
        ["up", { deltaY: -150 }, { deltaY: -50 }]
      ] as const
      for (const [direction, long, short] of cases) {
        const scene = yield* Scene.make(Drawer, {
          open: true,
          swipeDirection: direction
        }, standIn)
        assert.strictEqual(
          scene.get(popup).attrs?.["data-swipe-direction"],
          direction
        )
        scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
          .mounted(tracked(scene), release({ direction, ...short }))
        assert.deepStrictEqual(scene.current.emitted, [])
        scene.expectMount(tracked(scene)).mounted(
          tracked(scene),
          release({ direction, ...long })
        ).emitted(swiped)
      }
    }))

  it.effect("snaps between snap points, obeys snapToSequentialPoints, and dismisses on a strong flick down", () =>
    Effect.gen(function*() {
      const flickUp = release({
        direction: "up",
        deltaY: -100,
        velocityY: -1,
        releaseVelocityY: -3,
        height: 800
      })
      const scene = yield* Scene.make(Drawer, {
        open: true,
        snapPoints: [0.25, 0.5, 1]
      }, standIn)
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene)).mounted(
        tracked(scene),
        measured
      )
      assert.match(
        scene.get(popup).attrs?.style ?? "",
        /--drawer-height:800px;.*--drawer-snap-point-offset:600px;/
      )
      scene.expectMount(tracked(scene))
        .mounted(tracked(scene), flickUp)
        .emitted(snapped(1))
        .expectMount(tracked(scene))
        .mounted(
          tracked(scene),
          release({ direction: "up", deltaY: -250, height: 800 })
        )
        .emitted(snapped(0.5))
        .expectMount(tracked(scene))
        .mounted(
          tracked(scene),
          release({
            deltaY: 50,
            velocityY: 1,
            releaseVelocityY: 2,
            height: 800
          })
        )
        .emitted(swiped)
        .props({
          open: true,
          snapPoints: [0.25, 0.5, 1],
          snapToSequentialPoints: true
        })
        .expectMount(tracked(scene))
        .mounted(tracked(scene), flickUp)
        .emitted(snapped(0.5))
        .expectMount(tracked(scene))
        .mounted(
          tracked(scene),
          release({ direction: "up", deltaY: -590, height: 800 })
        )
        .emitted(snapped(1))
    }))

  it.effect("disableSwipeDismissal rests on the nearest snap point where a release would dismiss", () =>
    Effect.gen(function*() {
      const flickDown = release({ deltaY: 150, velocityY: 1, releaseVelocityY: 3, height: 800 })
      const props = { open: true, snapPoints: [0.25, 0.5, 1], disableSwipeDismissal: true }
      const scene = yield* Scene.make(Drawer, { ...props, snapPoint: 1 }, standIn)
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene)).mounted(tracked(scene), measured)
        .expectMount(tracked(scene))
        .mounted(tracked(scene), flickDown)
        .emitted(snapped(0.25))
        .props({ ...props, snapPoint: 0.25, snapToSequentialPoints: true })
        .expectMount(tracked(scene))
        .mounted(tracked(scene), flickDown)
        .props({ open: true, disableSwipeDismissal: true })
        .expectMount(tracked(scene))
        .mounted(tracked(scene), flickDown)
    }))

  it.effect("a release counts from where the popup was caught, and only a push toward its edge dismisses", () =>
    Effect.gen(function*() {
      const props = { open: true, snapPoints: [0.25, 0.5, 1] }
      const sequential = { ...props, snapToSequentialPoints: true }
      const flick = { velocityY: 1, releaseVelocityY: 1 }
      const cases = [
        [{ open: true }, { caught: 150, deltaY: 5 }, []],
        [{ open: true }, { caught: 90, deltaY: 20 }, [swiped]],
        [props, { caught: 150, direction: "up", deltaY: -20, height: 800 }, []],
        [props, { caught: 150, deltaY: 20, height: 800 }, [swiped]],
        // A flick stops at the snap point ahead of it.
        [{ ...sequential, snapPoint: 1 }, { caught: 250, deltaY: 30, height: 800, ...flick }, [snapped(0.5)]]
      ] as const
      for (const [props, fields, emitted] of cases) {
        const scene = yield* Scene.make(Drawer, props, standIn)
        scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
          .mounted(tracked(scene), measured)
          .expectMount(tracked(scene))
          .mounted(tracked(scene), release(fields))
        assert.deepStrictEqual(scene.current.emitted, emitted)
        for (const event of emitted) scene.emitted(event)
      }
    }))

  it.effect("snapTrigger moves to the next snap point and wraps, and snapStatus is a live region", () =>
    Effect.gen(function*() {
      const snapTrigger = Locator.attr("class", "snap")
      const status = Locator.attr("class", "status")
      const snapStandIn = {
        elements: Html,
        view: (drawer: Parts, h: H) =>
          drawer.popup(h.div.class("popup")).children(
            drawer.snapTrigger(
              h.button.class("snap").attr("aria-disabled", "true")
            ),
            drawer.snapStatus(h.div.class("status"))
          )
      }
      // Before measurement the order given, without the repeat. After, by height.
      const snapPoints = [0.5, 0.5, "240px", 1]
      const scene = yield* Scene.make(
        Drawer,
        { open: true, snapPoints: [0.5, 0.5] },
        snapStandIn
      )
      scene.expectMount(tracked(scene))
      assert.deepInclude(scene.get(status).attrs, {
        role: "status",
        "aria-live": "polite",
        "aria-atomic": "true"
      })
      assert.deepInclude(scene.get(snapTrigger).attrs, {
        type: "button",
        disabled: "",
        "data-disabled": ""
      })
      scene.click(snapTrigger)
      assert.deepStrictEqual(scene.current.emitted, [])

      scene.props({ open: true, snapPoints, snapPoint: 0.5 })
        .expectMount(tracked(scene))
      assert.isUndefined(scene.get(snapTrigger).attrs?.disabled)
      assert.isUndefined(scene.get(snapTrigger).attrs?.["aria-disabled"])
      scene.click(snapTrigger).emitted(snapped("240px"))
        .mounted(tracked(scene), measured)
        .expectMount(tracked(scene))
        .click(snapTrigger).emitted(snapped(1))
        .props({ open: true, snapPoints, snapPoint: 1 })
        .expectMount(tracked(scene))
        .click(snapTrigger).emitted(snapped("240px"))

      // Horizontal drawers and collapsed snap points disable the trigger.
      scene.props({ open: true, snapPoints, swipeDirection: "left" })
        .expectMount(tracked(scene))
      assert.strictEqual(scene.get(snapTrigger).attrs?.disabled, "")

      scene.props({ open: true, snapPoints: [0.5, 1] })
        .expectMount(tracked(scene))
        .mounted(
          tracked(scene),
          sent("Measured", { height: 400, viewport: 800, fontSize: 16 })
        )
      assert.strictEqual(scene.get(snapTrigger).attrs?.disabled, "")
      scene.expectMount(tracked(scene))
    }))

  it.effect("a refused dismiss puts the drawer back", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Drawer, { open: true }, standIn)
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
        .mounted(
          tracked(scene),
          release({ deltaY: 150, velocityY: 1, releaseVelocityY: 1 })
        )
        .emitted(swiped)
      assert.isTrue(argsOf(tracked(scene)).dismissed)
      assert.notInclude(
        scene.get(popup).attrs?.style,
        "--drawer-swipe-strength:1;"
      )
      scene.props({ open: false })
      assert.strictEqual(scene.get(popup).attrs?.["data-swipe-dismiss"], "")
      scene.props({ open: true })
      scene.expectMount(tracked(scene)).mounted(
        tracked(scene),
        sent("RefusedSwipe")
      )
      assert.isFalse(argsOf(tracked(scene)).dismissed)
      assert.include(
        scene.get(popup).attrs?.style,
        "--drawer-swipe-strength:1;"
      )
      scene.props({ open: false })
      assert.isUndefined(scene.get(popup).attrs?.["data-swipe-dismiss"])
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
    }))

  it.effect("emits what its dialog emits, an open with the reason trigger-press", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Drawer, { open: true }, standIn)
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
        .childEmit(Dialog, { _tag: "RequestedOpen", triggerId: "menu" })
        .emitted({
          _tag: "RequestedOpen",
          triggerId: "menu",
          reason: "trigger-press"
        })
        .childEmit(Dialog, { _tag: "RequestedClose", reason: "escape-key" })
        .emitted({ _tag: "RequestedClose", reason: "escape-key" })
        .childEmit(Dialog, { _tag: "Settled", open: false })
        .emitted({ _tag: "Settled", open: false })
    }))

  it.effect("a nested drawer's report marks the popup and stops its swipes", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Drawer, { open: true }, standIn)
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
        .mounted(
          tracked(scene),
          sent("ChangedNested", { count: 2, swiping: true, height: 300 })
        )
      assert.deepInclude(scene.get(popup).attrs, {
        "data-nested-drawer-open": "",
        "data-nested-drawer-swiping": ""
      })
      assert.include(scene.get(popup).attrs?.style, "--nested-drawers:2;")
      assert.include(
        scene.get(popup).attrs?.style,
        "--drawer-frontmost-height:300px;"
      )
      assert.isFalse(argsOf(tracked(scene)).enabled)
      scene.parts((drawer) => {
        assert.strictEqual(drawer.nestedDrawers, 2)
        assert.isTrue(drawer.nestedDrawerSwiping)
      })
      scene.expectMount(tracked(scene))
    }))

  it.effect("moves the page indent unless an open drawer is above it", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Drawer, { open: true }, standIn)
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
      scene.shared(DrawerProvider, { indent: "page" }).shared(Drawer, { open: false })
      assert.strictEqual(argsOf(tracked(scene)).indent, "page")
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
      scene.shared(Drawer, { open: true })
      assert.isNull(argsOf(tracked(scene)).indent)
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
    }))

  it.effect("the drawer's attributes win, and the consumer's style is kept", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Drawer, {
        open: true,
        swipeDirection: "left",
        snapPoints: [1]
      }, standIn)
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
      const attrs = scene.get(popup).attrs
      assert.deepInclude(attrs, { "data-swipe-direction": "left" })
      assert.isUndefined(attrs?.["data-swiping"])
      assert.isUndefined(attrs?.["data-nested-drawer-open"])
      assert.match(attrs?.style ?? "", /^color:red;--nested-drawers:0;/)
      assert.isUndefined(
        scene.get(Locator.attr("class", "backdrop")).attrs?.["data-swiping"]
      )
      assert.strictEqual(
        scene.get(area).attrs?.style,
        "z-index:1;touch-action:pan-y;pointer-events:none"
      )
      assert.strictEqual(
        scene.get(Locator.attr("class", "content")).attrs
          ?.["data-drawer-content"],
        ""
      )
      scene.parts((drawer) => {
        assert.strictEqual(drawer.swipeDirection, "left")
        assert.isTrue(drawer.expanded)
      })
    }))

  it.effect("a swipe on the area opens the drawer, and release distance or speed decides whether it stays open", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Drawer, { open: false }, standIn)
      scene.expectMount(tracked(scene)).expectMount(trackedArea(scene))
      assert.deepInclude(scene.get(area).attrs, {
        "data-closed": "",
        "data-swipe-direction": "up"
      })
      scene.mounted(
        trackedArea(scene),
        sent("StartedAreaSwipe", { key: argsOf(trackedArea(scene)).key })
      )
        .emitted(opened)
      assert.deepInclude(scene.get(area).attrs, { "data-swiping": "" })
      assert.strictEqual(scene.get(popup).attrs?.["data-swiping"], "")
      scene.props({ open: true }).expectMount(tracked(scene)).expectMount(
        trackedArea(scene)
      )
        .mounted(
          trackedArea(scene),
          sent("ReleasedAreaSwipe", {
            displacement: 100,
            velocity: 0.05,
            size: 400
          })
        )
        .emitted(swiped)

      const long = yield* openedByArea
      long.mounted(
        trackedArea(long),
        sent("ReleasedAreaSwipe", { displacement: 200, velocity: 0, size: 400 })
      )
      assert.deepStrictEqual(long.current.emitted, [])
      long.expectMount(tracked(long)).expectMount(trackedArea(long))

      const fast = yield* openedByArea
      fast.mounted(
        trackedArea(fast),
        sent("ReleasedAreaSwipe", {
          displacement: 10,
          velocity: 0.1,
          size: null
        })
      )
      assert.deepStrictEqual(fast.current.emitted, [])
      fast.expectMount(tracked(fast)).expectMount(trackedArea(fast))
    }))

  it.effect("a disabled area takes no pointer", () =>
    Effect.gen(function*() {
      const scene = yield* Scene.make(Drawer, { open: false }, {
        elements: Html,
        view: (drawer: Parts, h: H) =>
          h.div(
            drawer.swipeArea({
              element: h.div.class("area"),
              swipeDirection: "left",
              disabled: true
            })
          )
      })
      scene.expectMount(trackedArea(scene))
      assert.isTrue(argsOf(trackedArea(scene)).disabled)
      assert.deepInclude(scene.get(area).attrs, {
        "data-disabled": "",
        "data-swipe-direction": "left",
        style: "touch-action:pan-y;pointer-events:none"
      })
    }))
})

const PageMessage = UiSchema.TaggedEnum({ Toggled: { open: Schema.Boolean } })
const Page = Html.component({
  name: "Page",
  model: Schema.Struct({ open: Schema.Boolean }),
  message: PageMessage
}).make({
  init: () => ({ open: false }),
  update: {
    Toggled: ($, { open }) => ({ ...$.model, open })
  },
  view: (h, model) =>
    DrawerProvider(h, {
      view: (drawerProvider) =>
        h.div(
          drawerProvider.indentBackground(h.div.class("background")),
          drawerProvider.indent(h.div.class("indent")),
          Drawer(h, {
            props: { open: model.open },
            onEmit: {
              RequestedOpen: () => PageMessage.Toggled({ open: true }),
              RequestedClose: () => PageMessage.Toggled({ open: false }),
              Settled: () => undefined,
              Snapped: () => undefined
            },
            view: (drawer) =>
              h.div(
                drawer.trigger(h.button).children("Open"),
                drawer.portal(h.div)?.children(
                  drawer.popup(h.div).children(
                    drawer.close(h.button).children("Close")
                  )
                )
              )
          })
        )
    })
})

describe("DrawerProvider", () => {
  it.effect("is active while a drawer below it is open", () =>
    Effect.gen(function*() {
      const root = yield* TestHost.mount(Page, {})
      yield* TestHost.settle
      const parts = [
        Locator.attr("class", "indent"),
        Locator.attr("class", "background")
      ]
      const expectActive = (active: boolean) => {
        for (const part of parts) {
          assert.strictEqual(
            root.get(part).attrs?.["data-active"],
            active ? "" : undefined
          )
          assert.strictEqual(
            root.get(part).attrs?.["data-inactive"],
            active ? undefined : ""
          )
        }
      }
      expectActive(false)
      assert.strictEqual(
        root.get(parts[0]!).attrs?.style,
        "--drawer-swipe-progress:0"
      )
      Locator.fire(root.get(Locator.text("Open", { exact: true })), "click")
      yield* TestHost.settle
      expectActive(true)
      Locator.fire(root.get(Locator.text("Close", { exact: true })), "click")
      yield* TestHost.settle
      expectActive(false)
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))
})

// A drawer in a dialog's popup, and a dialog in the drawer's, all open.
const Mixed = Html.component({
  name: "Mixed",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    Dialog(h, {
      key: "outer",
      props: { open: true },
      view: (outerDialog) =>
        h.div(
          outerDialog.portal(h.div)?.children(
            outerDialog.popup(h.div.class("outer")).children(
              Drawer(h, {
                props: { open: true },
                view: (drawer) =>
                  h.div(
                    drawer.portal(h.div)?.children(
                      drawer.popup(h.div.class("middle")).children(
                        Dialog(h, {
                          key: "inner",
                          props: { open: true },
                          view: (innerDialog) =>
                            h.div(
                              innerDialog.portal(h.div)?.children(
                                innerDialog.popup(h.div.class("inner"))
                              )
                            )
                        })
                      )
                    )
                  )
              })
            )
          )
        )
    })
})

describe("a Drawer among Dialogs", () => {
  it.effect("is a nested dialog inside a dialog, and counts the dialog inside it", () =>
    Effect.gen(function*() {
      const root = yield* TestHost.mount(Mixed, {})
      yield* TestHost.settle
      const attrsOf = (name: string) => root.get(Locator.attr("class", name)).attrs
      assert.include(attrsOf("outer")?.style, "--nested-dialogs:2")
      assert.isUndefined(attrsOf("outer")?.["data-nested"])
      assert.deepInclude(attrsOf("middle"), {
        "data-nested": "",
        "data-nested-dialog-open": ""
      })
      assert.include(attrsOf("middle")?.style, "--nested-dialogs:1")
      assert.isUndefined(attrsOf("middle")?.["data-nested-drawer-open"])
      assert.strictEqual(attrsOf("inner")?.["data-nested"], "")
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))

  it.effect("an open drawer counts the one beside a closed drawer's popup in its view", () =>
    Effect.gen(function*() {
      const Status = Html.component({
        name: "DrawerStatus",
        model: Schema.Null,
        message: Schema.Never,
        reads: { drawer: Drawer }
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => h.span.class("status").children(String(h.reads.drawer.open))
      })
      const Page = Html.component({
        name: "DrawerStack",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) => {
          const drawer = (key: string, open: boolean, beside?: View.Content<never, any>) =>
            Drawer(h, {
              key,
              props: { open },
              view: (d) => h.div(d.portal(h.div)?.children(d.popup(h.div.class(key))), beside)
            })
          return DrawerProvider(h, {
            view: (provider) =>
              h.div(
                provider.indent(h.div.attr("id", "page")),
                drawer("outer", true, drawer("middle", false, h.div(Status(h, {}), drawer("inner", true))))
              )
          })
        }
      })
      const root = yield* TestHost.mount(Page, {})
      yield* TestHost.settle
      assert.include(root.get(Locator.attr("class", "outer")).attrs?.style, "--nested-drawers:1;")
      assert.strictEqual(Locator.textOf(root.get(Locator.attr("class", "status"))), "false")
      const { host } = yield* TestHost.TestHost
      const args = (mount: TestHost.TestMount) => mount.mount.args as Record<string, unknown>
      host.mounts().find((mount) => args(mount).id === "page")!.answer(sent("MountedIndent", { id: "page" }))
      yield* TestHost.settle
      // Only the outer drawer moves the page indent.
      const indents = host.mounts().flatMap((mount) => "drawerId" in args(mount) ? [args(mount).indent] : [])
      assert.deepStrictEqual(indents, ["page", null])
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))

  it.effect("a child drawer with nested: false keeps its backdrop and isn't counted by its parent", () =>
    Effect.gen(function*() {
      const Page = Html.component({
        name: "DrawerOptOut",
        model: Schema.Null,
        message: Schema.Never
      }).make({
        init: () => null,
        update: ($) => $.model,
        view: (h) =>
          Drawer(h, {
            key: "outer",
            props: { open: true },
            view: (outer) =>
              h.div(
                outer.portal(h.div)?.children(
                  outer.popup(h.div.class("outer")).children(
                    Drawer(h, {
                      key: "inner",
                      props: { open: true, nested: false },
                      view: (inner) =>
                        h.div(
                          inner.portal(h.div)?.children(
                            inner.backdrop(h.div.class("inner-backdrop")),
                            inner.popup(h.div).children("Inner")
                          )
                        )
                    })
                  )
                )
              )
          })
      })
      const root = yield* TestHost.mount(Page, {})
      yield* TestHost.settle
      const outer = root.get(Locator.attr("class", "outer")).attrs
      assert.isUndefined(outer?.["data-nested-drawer-open"])
      assert.isUndefined(outer?.["data-nested-dialog-open"])
      assert.isDefined(root.query(Locator.attr("class", "inner-backdrop")))
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())))
})
