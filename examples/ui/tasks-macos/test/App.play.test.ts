import { TestDevice } from "@effect/ui-native/testing"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as TestClock from "effect/testing/TestClock"
import { Locator, Play, TestHost } from "effect/ui/testing"
import { assert, it, vi } from "vitest"
import { App } from "../src/App.ts"

const layer = Layer.mergeAll(TestHost.layer(), TestDevice.layer("ios"), TestClock.layer())

it("uses the empty inbox message for whitespace-only searches", () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const app = yield* Play.make(App, {})
      yield* app.fire(Locator.text("Inbox"), "press")
      app.root.send({ _tag: "Closed" })
      yield* TestHost.settle
      yield* app.fire(Locator.tag("input"), "input", { value: "   " })
      assert.include(app.root.text(), "Nothing here")
    }).pipe(Effect.scoped, Effect.provide(layer))
  ))

it("updates due dates at midnight and when returning to the app after several days", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  try {
    vi.setSystemTime(new Date(2026, 11, 3, 23, 59, 59))
    await Effect.runPromise(
      Effect.gen(function*() {
        const device = yield* TestDevice.TestDevice
        const app = yield* Play.make(App, {})
        app.root.send({ _tag: "Closed" })
        yield* TestHost.settle
        vi.setSystemTime(new Date(2026, 11, 4))
        yield* TestClock.adjust("1 second")
        assert.include(app.root.text(), "Dec 3")
        yield* app.fire(Locator.text("Itineraries"), "press")
        app.root.send({ _tag: "Filtered", filter: "Upcoming" })
        yield* TestHost.settle
        const mapTask = "Pack the Tour du Mont Blanc map"
        assert.include(app.root.text(), mapTask)
        assert.include(app.root.text(), "Dec 6")
        device.setAppState("inactive")
        yield* TestHost.settle
        vi.setSystemTime(new Date(2026, 11, 6, 9))
        device.setAppState("active")
        yield* TestHost.settle
        assert.notInclude(app.root.text(), mapTask)
        app.root.send({ _tag: "Filtered", filter: "Today" })
        yield* TestHost.settle
        assert.include(app.root.text(), mapTask)
        assert.notInclude(app.root.text(), "Dec 6")
      }).pipe(Effect.scoped, Effect.provide(layer))
    )
  } finally {
    vi.useRealTimers()
  }
})
