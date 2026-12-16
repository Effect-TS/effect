import * as AccessibilityInfo from "@effect/ui-native/kit/AccessibilityInfo"
import * as Native from "@effect/ui-native/Native"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Assert } from "effect/testing"
import * as Command from "effect/ui/Command"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"
import { describe, it } from "vitest"
import * as FakeDevice from "../utils/FakeDevice.ts"
import * as FakeFabric from "../utils/FakeFabric.ts"

describe("AccessibilityInfo", () => {
  it("reads settings per platform, falling back to false when unsupported or unavailable", async () => {
    const info = FakeDevice.module({
      isTouchExplorationEnabled: (ok) => ok(true)
    }, { isTouchExplorationEnabled: 1 })
    const manager = FakeDevice.module({
      getCurrentReduceMotionState: (ok) => ok(true),
      getCurrentGrayscaleState: (_ok, fail) => fail({})
    }, { getCurrentReduceMotionState: 2 })
    const android = FakeDevice.make("android", {
      AccessibilityInfo: info.module
    })
    const ios = FakeDevice.make("ios", { AccessibilityManager: manager.module })
    Assert.isTrue(
      await FakeDevice.run(
        android.device,
        AccessibilityInfo.isEnabled("screenReader")
      )
    )
    Assert.isFalse(
      await FakeDevice.run(
        android.device,
        AccessibilityInfo.isEnabled("boldText")
      )
    )
    Assert.isTrue(
      await FakeDevice.run(
        ios.device,
        AccessibilityInfo.isEnabled("reduceMotion")
      )
    )
    Assert.isFalse(
      await FakeDevice.run(ios.device, AccessibilityInfo.isEnabled("grayscale"))
    )
    Assert.isFalse(
      await FakeDevice.run(
        FakeDevice.make("unknown").device,
        AccessibilityInfo.isEnabled("grayscale")
      )
    )
  })

  it("sends the setting once read, ignores stale answers, and cleans up", async () => {
    let iosAnswer: (enabled: boolean) => void = () => {}
    const ios = FakeDevice.make("ios", {
      AccessibilityManager: FakeDevice.module({
        getCurrentVoiceOverState: (ok) => (iosAnswer = ok)
      }).module
    })
    const iosListener = await FakeDevice.listen(
      ios.device,
      (got) => AccessibilityInfo.onChange("screenReader", got)
    )
    iosAnswer(true)
    ios.emit("screenReaderChanged", false)
    await iosListener.settle()
    Assert.equals(iosListener.values(), [true, false])
    await iosListener.close()
    Assert.strictEquals(ios.listening("screenReaderChanged"), 0)

    let androidAnswer: (enabled: boolean) => void = () => {}
    const android = FakeDevice.make("android", {
      AccessibilityInfo: FakeDevice.module({
        isReduceMotionEnabled: (ok) => (androidAnswer = ok)
      }).module
    })
    const androidListener = await FakeDevice.listen(
      android.device,
      (got) => AccessibilityInfo.onChange("reduceMotion", got)
    )
    android.emit("reduceMotionDidChange", true)
    androidAnswer(false)
    await androidListener.settle()
    Assert.equals(androidListener.values(), [true])
    await androidListener.close()
  })

  it("stops listening when the first answer, read synchronously, ends the Subscription", async () => {
    const manager = FakeDevice.module({
      getCurrentReduceMotionState: (ok) => ok(true)
    })
    const ios = FakeDevice.make("ios", { AccessibilityManager: manager.module })
    const Message = UiSchema.TaggedEnum({ Read: {} })
    const Once = Native.component({
      name: "Once",
      model: Schema.Boolean,
      message: Message
    }).make({
      init: () => true,
      update: { Read: () => false },
      subscriptions: ({ model }) =>
        model
          ? [AccessibilityInfo.onChange("reduceMotion", Message.Read())]
          : [],
      view: (h) => h.text.children("once")
    })
    const mounted = await FakeFabric.mount((root) =>
      Effect.provideService(
        Renderer.mount(Once, {}, root),
        Native.Device,
        ios.device
      )
    )
    await mounted.settle()
    Assert.strictEquals(ios.listening("reduceMotionChanged"), 0)
    Assert.equals(
      manager.calls.filter(([method]) => method !== "getCurrentReduceMotionState"),
      [["addListener", "reduceMotionChanged"], ["removeListeners", 1]]
    )
    await mounted.close()
  })

  it("announces, reports finished announcements on iOS, and queries Android timeout", async () => {
    const manager = FakeDevice.module()
    const ios = FakeDevice.make("ios", { AccessibilityManager: manager.module })
    await FakeDevice.run(ios.device, AccessibilityInfo.announce("Saved"))
    await FakeDevice.run(
      ios.device,
      AccessibilityInfo.Announce.make({
        announcement: "Sent",
        options: { queue: true }
      }).effect
    )
    Assert.equals(manager.calls, [
      ["announceForAccessibility", "Saved"],
      ["announceForAccessibilityWithOptions", "Sent", { queue: true }]
    ])

    const finished = await FakeDevice.listen(
      ios.device,
      (got) => AccessibilityInfo.onAnnouncementFinished(got)
    )
    ios.emit("announcementFinished", { announcement: "Saved", success: true })
    await finished.settle()
    Assert.equals(finished.values(), [{
      announcement: "Saved",
      success: true
    }])
    await finished.close()

    const android = FakeDevice.make("android", {
      AccessibilityInfo: FakeDevice.module({
        getRecommendedTimeoutMillis: (ms, ok) => ok(ms * 2)
      }).module
    })
    Assert.strictEquals(
      await FakeDevice.run(
        android.device,
        AccessibilityInfo.recommendedTimeout(3000)
      ),
      6000
    )
    Assert.strictEquals(
      await FakeDevice.run(
        ios.device,
        AccessibilityInfo.recommendedTimeout(3000)
      ),
      3000
    )
  })

  it("moves the screen reader's focus to a view", async () => {
    const Title = Native.ref("Title")
    const Message = UiSchema.TaggedEnum({
      Opened: {},
      Focused: { found: Schema.Boolean }
    })
    const Screen = Native.component({
      name: "Screen",
      model: Schema.Struct({ found: Schema.NullOr(Schema.Boolean) }),
      message: Message
    }).make({
      init: () => ({ found: null }),
      update: {
        Opened: ($) =>
          $.run(
            AccessibilityInfo.Focus.make({ ref: Title }).pipe(
              Command.map((found) => Message.Focused({ found }))
            )
          ),
        Focused: ($, { found }) => $.set({ found })
      },
      view: (h) => h.text.ref(Title).children("Settings")
    })
    const mounted = await FakeFabric.mount((root) => Renderer.mount(Screen, {}, root))
    mounted.root.send(Message.Opened())
    for (let i = 0; i < 3; i++) await mounted.settle()
    const title = mounted.find(FakeFabric.byName("RCTText"))
    Assert.equals(mounted.fabric.accessibilityEvents, [[
      title.tag,
      "focus"
    ]])
    Assert.isTrue(mounted.root.model()?.found)
    await mounted.close()
  })
})
