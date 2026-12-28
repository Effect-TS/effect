import * as HappyDom from "@effect/testing/HappyDom"
import * as Jsdom from "@effect/testing/Jsdom"
import { Effect } from "effect"
import { Assert, Test } from "effect/testing"

const descriptors = () =>
  ["window", "self", "parent", "top", "document", "URL", "Request", "addEventListener", "jsdom"].map((key) =>
    Object.getOwnPropertyDescriptor(globalThis, key)
  )

export default Test.root("release")([
  Test.test("restores the runtime after each environment")(function*() {
    const before = descriptors()
    for (const layer of [HappyDom.layer(), Jsdom.layer()]) {
      yield* Effect.sync(() => Assert.strictEquals(document.body.tagName, "BODY")).pipe(Effect.provide(layer))
      Assert.equals(descriptors(), before)
    }
  })
])
