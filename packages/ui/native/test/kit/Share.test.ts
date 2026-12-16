import * as Share from "@effect/ui-native/kit/Share"
import * as Effect from "effect/Effect"
import { Assert } from "effect/testing"
import { assert, describe, it } from "vitest"
import * as FakeDevice from "../utils/FakeDevice.ts"

describe("Share", () => {
  it("shares on Android with the URL appended, and fails its Command without the module", async () => {
    const module = FakeDevice.module({
      share: () => Promise.resolve({ action: "sharedAction" })
    })
    const fake = FakeDevice.make("android", { ShareModule: module.module })
    const shared = await FakeDevice.run(
      fake.device,
      Share.share({
        message: "Effect",
        url: "https://effect.website",
        title: "Hi",
        dialogTitle: "Share"
      })
    )
    Assert.equals(shared, {
      action: "shared",
      activityType: undefined
    })
    Assert.equals(module.calls, [[
      "share",
      { title: "Hi", message: "Effect https://effect.website" },
      "Share"
    ]])
    Assert.isFailure(
      await FakeDevice.run(
        FakeDevice.make("android").device,
        Share.Share.make({ message: "Hi" }).effect
      )
    )
  })

  it("passes iOS only numeric processed tints, and handles activity, dismissal and errors", async () => {
    const sheets = FakeDevice.module({
      showShareActionSheetWithOptions: (_options, _onError, onDone) => onDone(true, "com.apple.UIKit.activity.Mail")
    })
    const fake = FakeDevice.make("ios", { ActionSheetManager: sheets.module })
    Assert.equals(
      await FakeDevice.run(
        fake.device,
        Share.share({
          url: "https://effect.website",
          subject: "Look",
          tintColor: "red"
        })
      ),
      { action: "shared", activityType: "com.apple.UIKit.activity.Mail" }
    )
    assert.deepInclude(sheets.calls[0][1] as object, {
      url: "https://effect.website",
      subject: "Look",
      tintColor: 0xffff0000
    })

    await FakeDevice.run(
      fake.device,
      Share.share({ message: "Hi", tintColor: "nope" })
    )
    Assert.isUndefined((sheets.calls[1][1] as any).tintColor)

    const dismissed = FakeDevice.make("ios", {
      ActionSheetManager: FakeDevice.module({
        showShareActionSheetWithOptions: (_options, _onError, onDone) => onDone(false, null)
      }).module
    })
    Assert.equals(
      await FakeDevice.run(dismissed.device, Share.share({ message: "Hi" })),
      { action: "dismissed" }
    )
    const failed = FakeDevice.make("ios", {
      ActionSheetManager: FakeDevice.module({
        showShareActionSheetWithOptions: (_options, onError) => onError({ message: "No" })
      }).module
    })
    Assert.strictEquals(
      (await FakeDevice.run(
        failed.device,
        Effect.flip(Share.share({ message: "Hi" }))
      )).method,
      "showShareActionSheetWithOptions"
    )
  })

  it("fails before calling native when both message and URL are missing", async () => {
    const sheets = FakeDevice.module()
    const fake = FakeDevice.make("ios", { ActionSheetManager: sheets.module })
    // @ts-expect-error A message or a URL is required.
    const empty: Share.Options = { subject: "Hi" }
    const error = await FakeDevice.run(
      fake.device,
      Effect.flip(Share.share(empty))
    )
    Assert.strictEquals(error.module, "ActionSheetManager")
    const command = await FakeDevice.run(
      fake.device,
      Share.Share.make({ subject: "Hi" } as any).effect
    )
    Assert.isFailure(command)
    Assert.equals(sheets.calls, [])
  })
})
