import { RefreshControl } from "@effect/ui-native/kit/RefreshControl"
import * as Native from "@effect/ui-native/Native"
import * as Schema from "effect/Schema"
import { Assert } from "effect/testing"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"
import { describe, it } from "vitest"
import * as FakeFabric from "./utils/FakeFabric.ts"

const Message = UiSchema.TaggedEnum({
  Pulled: {},
  Loaded: {},
  Rekeyed: {},
  Toggled: {}
})

const Feed = Native.component({
  name: "Feed",
  model: Schema.Struct({
    pulls: Schema.Number,
    loading: Schema.Boolean,
    key: Schema.String,
    refreshable: Schema.Boolean
  }),
  message: Message
}).make({
  init: () => ({ pulls: 0, loading: false, key: "a", refreshable: true }),
  update: {
    // Only the first pull starts loading.
    Pulled: ($) => $.evolve({ pulls: (pulls) => pulls + 1, loading: $.model.pulls === 0 }),
    Loaded: ($) => $.evolve({ loading: false }),
    Rekeyed: ($) => $.evolve({ key: () => "b" }),
    Toggled: ($) => $.evolve({ refreshable: (on) => !on })
  },
  view: (h, model) =>
    h.view.children(
      h.scroll.style({
        flex: 1,
        margin: 4,
        backgroundColor: "white",
        position: model.loading ? "relative" : undefined
      })
        .prop("nestedScrollEnabled", false).children(
          model.refreshable &&
            RefreshControl(h)
              .key(model.key)
              .refreshing(model.loading)
              .style({ colors: ["red"] })
              .on("refresh", Message.Pulled())
        )
    )
})

const setup = (os: string) =>
  FakeFabric.mount(
    (root) => Renderer.mount(Feed, {}, root),
    { color: (color) => `processed ${String(color)}`, os }
  )

describe("RefreshControl", () => {
  it("wraps the scroll view on Android, taking its outer layout, and keeps refreshing controlled", async () => {
    const { fabric, find, printed, root, settle } = await setup("android")
    Assert.strictEquals(
      printed(),
      "<RCTView><AndroidSwipeRefreshLayout><RCTScrollView><RCTScrollContentView></></></></>"
    )
    const control = () => find(FakeFabric.byName("AndroidSwipeRefreshLayout"))
    const scroll = find(FakeFabric.byName("RCTScrollView"))
    Assert.equals(control().props, {
      flex: 1,
      margin: 4,
      refreshing: false,
      colors: ["processed red"],
      onRefresh: true
    })
    Assert.equals(scroll.props, {
      overflow: "scroll",
      backgroundColor: "processed white",
      nestedScrollEnabled: false,
      flexGrow: 1,
      flexShrink: 1
    })

    // Native shows the indicator when the pull starts, so taking it sends
    // nothing; stopping it, or rejecting a pull, tells native.
    const tag = control().tag
    fabric.emit(control(), "topRefresh", {})
    await settle()
    Assert.strictEquals(control().props.position, "relative")
    root.send(Message.Loaded())
    await settle()
    Assert.isFalse("position" in control().props)
    fabric.emit(control(), "topRefresh", {})
    await new Promise((resolve) => setTimeout(resolve, 10))
    Assert.equals(fabric.commands, [
      [tag, "setNativeRefreshing", [false]],
      [tag, "setNativeRefreshing", [false]]
    ])

    // A sole child with a new key is inserted before the old one is removed.
    root.send(Message.Rekeyed())
    await settle()
    Assert.strictEquals(
      printed(),
      "<RCTView><AndroidSwipeRefreshLayout><RCTScrollView><RCTScrollContentView></></></></>"
    )
    Assert.notStrictEquals(control().tag, tag)
    Assert.equals(control().props, {
      flex: 1,
      margin: 4,
      refreshing: false,
      colors: ["processed red"],
      onRefresh: true
    })

    root.send(Message.Toggled())
    await settle()
    Assert.strictEquals(
      printed(),
      "<RCTView><RCTScrollView><RCTScrollContentView></></></>"
    )
    const unwrapped = find(FakeFabric.byName("RCTScrollView"))
    Assert.notStrictEquals(unwrapped.tag, scroll.tag)
    Assert.equals(unwrapped.props, {
      overflow: "scroll",
      backgroundColor: "processed white",
      nestedScrollEnabled: false,
      flex: 1,
      margin: 4
    })
  })

  it("puts a hidden view in the scroll view, before its content, on iOS", async () => {
    const { find, printed } = await setup("ios")
    Assert.strictEquals(
      printed(),
      "<RCTView><RCTScrollView><PullToRefreshView></><RCTScrollContentView></></></>"
    )
    Assert.strictEquals(
      find(FakeFabric.byName("PullToRefreshView")).props.position,
      "absolute"
    )
    Assert.strictEquals(find(FakeFabric.byName("RCTScrollView")).props.margin, 4)
  })
})
