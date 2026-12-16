import * as Linking from "@effect/ui-native/kit/Linking"
import * as Native from "@effect/ui-native/Native"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"
import * as FakeDevice from "../utils/FakeDevice.ts"

const answers = {
  openURL: (url: string) =>
    url.startsWith("https:")
      ? Promise.resolve()
      : Promise.reject(new Error("No app")),
  canOpenURL: (url: string) => Promise.resolve(url.startsWith("https:")),
  getInitialURL: () => Promise.resolve(null),
  sendIntent: () => Promise.resolve()
}

describe("Linking", () => {
  it("calls platform modules, sends Android intents, and surfaces failures as DeviceError and Result", async () => {
    const ios = FakeDevice.module(answers)
    const android = FakeDevice.module(answers)
    const iosDevice = FakeDevice.make("ios", { LinkingManager: ios.module }).device
    const androidDevice = FakeDevice.make("android", { IntentAndroid: android.module }).device

    await FakeDevice.run(iosDevice, Linking.openURL("https://a.test"))
    Assert.isTrue(
      await FakeDevice.run(androidDevice, Linking.canOpenURL("https://b.test"))
    )
    Assert.equals(
      await FakeDevice.run(androidDevice, Linking.initialURL),
      Option.none()
    )
    const extras = [{ key: "k", value: 1 }]
    await FakeDevice.run(
      androidDevice,
      Linking.sendIntent("action.VIEW", extras)
    )
    Assert.equals(ios.calls, [["openURL", "https://a.test"]])
    Assert.equals(android.calls, [
      ["canOpenURL", "https://b.test"],
      ["getInitialURL"],
      ["sendIntent", "action.VIEW", extras]
    ])

    const rejected = await FakeDevice.run(
      iosDevice,
      Effect.flip(Linking.openURL("mailto:a"))
    )
    Assert.instanceOf(rejected, Native.DeviceError)
    Assert.strictEquals(rejected.method, "openURL")
    Assert.strictEquals(
      (await FakeDevice.run(
        iosDevice,
        Effect.flip(Linking.sendIntent("action.VIEW"))
      )).method,
      "sendIntent"
    )
    Assert.strictEquals(
      (await FakeDevice.run(
        FakeDevice.make("unknown").device,
        Effect.flip(Linking.openSettings)
      )).module,
      "LinkingManager"
    )
    Assert.equals(
      Linking.CanOpen.make({ url: "https://a.test" }).args,
      { url: "https://a.test" }
    )
    Assert.isFailure(
      await FakeDevice.run(
        iosDevice,
        Linking.Open.make({ url: "mailto:a" }).effect
      )
    )
  })

  it("delivers incoming URLs via onURL and urls stream with iOS listener cleanup", async () => {
    const linking = FakeDevice.module(answers)
    const ios = FakeDevice.make("ios", { LinkingManager: linking.module })
    const listener = await FakeDevice.listen(
      ios.device,
      (got) => Linking.onURL(got)
    )
    await listener.settle()
    ios.emit("url", { url: "app://a" })
    await listener.settle()
    Assert.equals(listener.values(), ["app://a"])
    Assert.equals(linking.calls, [["addListener", "url"]])
    await listener.close()
    Assert.equals(linking.calls.at(-1), ["removeListeners", 1])
    Assert.strictEquals(ios.listening("url"), 0)

    const android = FakeDevice.make("android", {
      IntentAndroid: FakeDevice.module(answers).module
    })
    const urls = Effect.runPromise(
      Linking.urls.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.provideService(Native.Device, android.device)
      )
    )
    while (android.listening("url") === 0) {
      await new Promise((r) => setTimeout(r, 1))
    }
    android.emit("url", { url: "app://a" })
    android.emit("url", { url: "app://b" })
    Assert.equals(await urls, ["app://a", "app://b"])
  })
})
