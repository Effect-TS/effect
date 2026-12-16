// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { Assert } from "effect/testing"
import { BrowserHost, HtmlImages } from "effect/ui/html"
import { TestImages } from "effect/ui/html/testing"

describe("HtmlImages.Images", () => {
  it.effect("BrowserHost's loads in its document, and an image without pixels is an error", () =>
    Effect.gen(function*() {
      const context = yield* Layer.build(BrowserHost.layer())
      const load = (src: string) =>
        HtmlImages.Images.use((images) => images.load({ src })).pipe(
          Effect.provide(context)
        )
      Assert.strictEquals(
        yield* load("data:image/gif;base64,R0lGODlhAQABAAAAACw="),
        "loaded"
      )
      Assert.strictEquals(yield* load("/missing.png"), "error")
    }).pipe(Effect.scoped))

  it.effect("TestImages settles the loads of a source, and throws for one with none pending", () =>
    Effect.gen(function*() {
      const images = TestImages.make()
      const fiber = yield* Effect.forkChild(
        images.load({ src: "/ada.png", sizes: undefined })
      )
      yield* Effect.yieldNow
      Assert.includes(
        Assert.throws(() => images.settle({ src: "/grace.png" }, "loaded"), Error).message,
        `TestImages: no load of {"src":"/grace.png"} is pending; pending: [{"src":"/ada.png"}]`
      )
      images.settle({ src: "/ada.png" }, "error")
      Assert.strictEquals(yield* Fiber.join(fiber), "error")
    }))
})
