import * as AccessibilityInfo from "@effect/ui-native/kit/AccessibilityInfo"
import * as Alert from "@effect/ui-native/kit/Alert"
import * as Appearance from "@effect/ui-native/kit/Appearance"
import * as AppState from "@effect/ui-native/kit/AppState"
import * as BackHandler from "@effect/ui-native/kit/BackHandler"
import * as Dimensions from "@effect/ui-native/kit/Dimensions"
import * as Keyboard from "@effect/ui-native/kit/Keyboard"
import * as Linking from "@effect/ui-native/kit/Linking"
import * as PermissionsAndroid from "@effect/ui-native/kit/PermissionsAndroid"
import * as Share from "@effect/ui-native/kit/Share"
import * as StatusBar from "@effect/ui-native/kit/StatusBar"
import * as Vibration from "@effect/ui-native/kit/Vibration"
import * as Native from "@effect/ui-native/Native"
import { TestDevice } from "@effect/ui-native/testing"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { Assert } from "effect/testing"
import * as Command from "effect/ui/Command"
import * as Renderer from "effect/ui/Renderer"
import { Locator, Play, TestHost } from "effect/ui/testing"
import * as UiSchema from "effect/ui/UiSchema"
import { describe, it } from "vitest"

const run = <A, E>(
  platform: TestDevice.Platform,
  test: (device: TestDevice.TestDevice) => Effect.Effect<A, E, any>
) =>
  Effect.runPromise(
    TestDevice.TestDevice.use(test).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(TestHost.layer(), TestDevice.layer(platform)))
    ) as Effect.Effect<A, E>
  )

const open = <A, E>(effect: Effect.Effect<A, E>) => Effect.forkChild(effect, { startImmediately: true })

describe("TestDevice", () => {
  describe.each(["android", "ios"] as const)("on %s", (platform) => {
    const android = platform === "android"

    it("reports what the test sets", () =>
      run(platform, (device) =>
        Effect.gen(function*() {
          const size = { width: 390, height: 844, scale: 3, fontScale: 1 }
          Assert.equals(yield* Dimensions.get, {
            window: size,
            screen: size
          })
          device.resize({ width: 844, height: 390 }, {
            width: 844,
            height: 400,
            scale: 2
          })
          device.setFontScale(1.5)
          Assert.equals(yield* Dimensions.get, {
            window: { width: 844, height: 390, scale: 3, fontScale: 1.5 },
            screen: { width: 844, height: 400, scale: 2, fontScale: 1.5 }
          })

          Assert.strictEquals(yield* Appearance.get, "light")
          device.setColorScheme("dark")
          Assert.strictEquals(yield* Appearance.get, "dark")
          yield* Appearance.setColorScheme("light")
          device.setColorScheme("dark")
          Assert.strictEquals(yield* Appearance.get, "light")
          yield* Appearance.setColorScheme("auto")
          Assert.strictEquals(yield* Appearance.get, "dark")

          Assert.strictEquals(yield* AppState.get, "active")
          device.setAppState("background")
          Assert.strictEquals(yield* AppState.get, "background")

          Assert.isUndefined(yield* Keyboard.get)
          device.showKeyboard(300)
          Assert.equals(yield* Keyboard.get, {
            screenX: 0,
            screenY: 100,
            width: 844,
            height: 300,
            duration: android ? 0 : 250,
            easing: "keyboard"
          })
          yield* Keyboard.dismiss
          Assert.isUndefined(yield* Keyboard.get)

          device.setInitialURL("app://start")
          Assert.equals(
            yield* Linking.initialURL,
            Option.some("app://start")
          )
          device.setOpenable((url) => url.startsWith("https:"))
          Assert.isFalse(yield* Linking.canOpenURL("mailto:ada@example.com"))
          const error = yield* Effect.flip(
            Linking.openURL("mailto:ada@example.com")
          )
          Assert.strictEquals(error._tag, "DeviceError")

          device.setPermission("android.permission.CAMERA", "granted")
          Assert.strictEquals(
            yield* PermissionsAndroid.check("android.permission.CAMERA"),
            android
          )
          Assert.equals(
            yield* PermissionsAndroid.requestMultiple([
              "android.permission.CAMERA",
              "android.permission.RECORD_AUDIO"
            ]),
            {
              "android.permission.CAMERA": android ? "granted" : "denied",
              "android.permission.RECORD_AUDIO": "denied"
            }
          )

          device.setAccessibility("reduceMotion", true)
          device.setAccessibility("boldText", true)
          Assert.isTrue(yield* AccessibilityInfo.isEnabled("reduceMotion"))
          Assert.strictEquals(
            yield* AccessibilityInfo.isEnabled("boldText"),
            !android
          )
        })))

    it("sends events to Subscriptions", () =>
      run(platform, (device) =>
        Effect.gen(function*() {
          const Message = UiSchema.TaggedEnum({ Got: { value: Schema.String } })
          const got = (value: string) => Message.Got({ value })
          const Listener = Native.component({
            name: "Listener",
            model: Schema.Array(Schema.String),
            message: Message
          }).make({
            init: () => [],
            update: { Got: ($, { value }) => [...$.model, value] },
            subscriptions: () => [
              Appearance.onChange(got),
              AppState.onMemoryWarning(got("memory")),
              Linking.onURL(got),
              AccessibilityInfo.onChange("screenReader", (on) => got(`screenReader ${on}`)),
              BackHandler.onPress(got("back"))
            ],
            view: (h) => h.text.children("listening")
          })
          const play = yield* Play.make(Listener, {})
          device.setColorScheme("dark")
          if (android) {
            Assert.match(Assert.throws(() => device.memoryWarning(), Error).message, /no memory warning/)
          } else {
            device.memoryWarning()
          }
          device.receiveURL("app://note/1")
          device.setAccessibility("screenReader", true)
          if (android) device.pressBack()
          yield* TestHost.settle
          Assert.equals(play.root.model(), [
            "light",
            "screenReader false",
            "dark",
            ...(android ? [] : ["memory"]),
            "app://note/1",
            "screenReader true",
            ...(android ? ["back"] : [])
          ])
        })))

    it("opens dialogs until answered, and logs what the app asked", () =>
      run(platform, (device) =>
        Effect.gen(function*() {
          const buttons = [
            { id: "later", text: "Later" },
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "delete", text: "Delete", style: "destructive" }
          ] as const
          const alert = yield* open(
            Alert.alert({ title: "Delete?", buttons, cancelable: true })
          )
          Assert.match(Assert.throws(() => device.answerAlert("Keep"), Error).message, /no button "Keep"/)
          device.answerAlert("Cancel")
          Assert.strictEquals(yield* Fiber.join(alert), "cancel")

          // Buttons with the same text, which only an id tells apart.
          const four = [
            { id: "first", text: "OK" },
            { id: "later", text: "Later" },
            { id: "save", text: "OK" },
            { id: "discard", text: "OK", style: "destructive" }
          ] as const
          const leave = yield* open(
            Alert.alert({ title: "Leave?", buttons: four })
          )
          Assert.match(Assert.throws(() => device.answerAlert("OK"), Error).message, /several "OK" buttons/)
          if (android) {
            Assert.match(
              Assert.throws(() => device.answerAlert({ buttons: four, id: "first" }), Error).message,
              /only the last three buttons/
            )
          }
          device.answerAlert({ buttons: four, id: "discard" })
          Assert.strictEquals(yield* Fiber.join(leave), "discard")

          const dismissed = yield* open(
            Alert.alert({ title: "Hi", cancelable: true })
          )
          if (android) {
            // Back goes to the alert, and a new alert dismisses the open one.
            device.pressBack()
            Assert.isUndefined(yield* Fiber.join(dismissed))
            const stuck = yield* open(Alert.alert({ title: "Hi" }))
            device.pressBack()
            Assert.match(Assert.throws(() => device.dismissAlert(), Error).message, /isn't cancelable/)
            const next = yield* open(
              Alert.alert({
                title: "Next",
                buttons: [{ id: "next", text: "Next" }]
              })
            )
            Assert.isUndefined(yield* Fiber.join(stuck))
            Assert.match(Assert.throws(() => device.answerAlert("OK"), Error).message, /no button "OK"/)
            device.answerAlert("Next")
            Assert.strictEquals(yield* Fiber.join(next), "next")
            device.pressBack()
          } else {
            Assert.match(Assert.throws(() => device.dismissAlert(), Error).message, /only with a button/)
            device.answerAlert("OK")
            Assert.strictEquals(yield* Fiber.join(dismissed), "ok")
          }

          const prompt = yield* open(
            Effect.result(
              Alert.prompt({ title: "Sign in", type: "login-password" })
            )
          )
          if (android) {
            Assert.match(Assert.throws(() => device.answerPrompt("OK", "secret"), Error).message, /No prompt is open/)
            Assert.isFailure(yield* Fiber.join(prompt))
          } else {
            device.answerPrompt({ buttons: [], id: "ok" }, "secret", "ada")
            Assert.equals(
              yield* Fiber.join(prompt),
              Result.succeed({
                id: "ok" as const,
                text: "secret",
                login: "ada"
              })
            )
          }

          const share = yield* open(
            Share.share({ message: "Hi", url: "https://effect.website" })
          )
          if (android) {
            Assert.match(Assert.throws(() => device.answerShare(), Error).message, /once the sheet opens/)
          } else {
            device.answerShare("com.apple.mail")
          }
          Assert.equals(yield* Fiber.join(share), {
            action: "shared",
            activityType: android ? undefined : "com.apple.mail"
          })
          if (!android) {
            const unshared = yield* open(Share.share({ message: "Hi" }))
            device.dismissShare()
            Assert.equals(yield* Fiber.join(unshared), {
              action: "dismissed"
            })
          }

          yield* Linking.openURL("https://effect.website")
          yield* Linking.openSettings
          yield* PermissionsAndroid.request("android.permission.CAMERA")
          yield* Vibration.vibrate(100)
          const pattern = yield* open(Vibration.pattern([100]))
          yield* Vibration.cancel
          yield* Fiber.join(pattern)
          yield* StatusBar.setStyle("light-content")
          yield* StatusBar.setHidden(true)
          yield* AccessibilityInfo.announce("Saved")
          yield* Appearance.setColorScheme("dark")
          yield* BackHandler.exit

          const alerts: ReadonlyArray<TestDevice.Entry> = android
            ? [
              {
                _tag: "Alert",
                title: "Delete?",
                buttons: ["Later", "Cancel", "Delete"]
              },
              {
                _tag: "Alert",
                title: "Leave?",
                buttons: ["Later", "OK", "OK"]
              },
              { _tag: "Alert", title: "Hi", buttons: ["OK"] },
              { _tag: "Alert", title: "Hi", buttons: ["OK"] },
              { _tag: "Alert", title: "Next", buttons: ["Next"] },
              { _tag: "Exit" },
              { _tag: "Share", message: "Hi https://effect.website" }
            ]
            : [
              {
                _tag: "Alert",
                title: "Delete?",
                buttons: ["Later", "Cancel", "Delete"]
              },
              {
                _tag: "Alert",
                title: "Leave?",
                buttons: ["OK", "Later", "OK", "OK"]
              },
              { _tag: "Alert", title: "Hi", buttons: ["OK"] },
              {
                _tag: "Prompt",
                title: "Sign in",
                buttons: ["OK"],
                type: "login-password"
              },
              { _tag: "Share", message: "Hi", url: "https://effect.website" },
              { _tag: "Share", message: "Hi" }
            ]
          Assert.equals(device.log(), [
            ...alerts,
            { _tag: "OpenURL", url: "https://effect.website" },
            { _tag: "OpenSettings" },
            ...(android
              ? [
                {
                  _tag: "RequestPermissions",
                  permissions: ["android.permission.CAMERA"]
                } as const
              ]
              : []),
            { _tag: "Vibrate", duration: 100 },
            ...(android
              ? [
                {
                  _tag: "VibratePattern",
                  pattern: [100],
                  repeat: false
                } as const,
                { _tag: "CancelVibration" } as const
              ]
              : []),
            { _tag: "StatusBarStyle", style: "light-content" },
            { _tag: "StatusBarHidden", hidden: true },
            { _tag: "Announce", announcement: "Saved" },
            { _tag: "SetColorScheme", colorScheme: "dark" },
            ...(android ? [{ _tag: "Exit" } as const] : [])
          ])
        })))
  })

  // The fake Native.Host doesn't depend on the platform.
  it("runs Commands on the views", () =>
    run("ios", (device) =>
      Effect.gen(function*() {
        const List = Native.ref("List")
        const Message = UiSchema.TaggedEnum({
          Pressed: {},
          Measured: { width: Schema.Number }
        })
        const Measure = Command.make("Measure", { args: {} }, () =>
          Effect.gen(function*() {
            const host = yield* Native.Host
            const list = yield* Renderer.Refs.use((refs) => refs.lookup(List))
            const node = Option.getOrThrow(list)
            host.scrollTo(node, 0, 40)
            return Message.Measured({ width: host.measure(node)?.width ?? 0 })
          }))
        const Screen = Native.component({
          name: "Screen",
          model: Schema.Number,
          message: Message
        }).make({
          init: () => 0,
          update: {
            Pressed: ($) => $.run(Measure.make({})),
            Measured: (_, { width }) => width
          },
          view: (h, width) =>
            h.scroll.ref(List).children(
              h.view.on("press", Message.Pressed()).children(
                h.text.children(`width:${width}`)
              )
            )
        })
        const play = yield* Play.make(Screen, {})
        const list = play.root.get(Locator.tag("scroll"))
        device.setMeasure((node) => node === list ? { x: 0, y: 0, width: 120, height: 600 } : undefined)
        yield* play.fire(Locator.text("width:0"), "press")
        yield* play.expect(Locator.text("width:120")).toExist()
        Assert.equals(device.log(), [{
          _tag: "Command",
          node: list,
          name: "scrollTo",
          args: [0, 40, true]
        }])
      })))
})
