// What a file sees of the DOM when it is imported, in the labels of its tests,
// which the host reads from the report
import { Duration, Effect } from "effect"
import { Assert, Test, TestServices } from "effect/testing"

const global = globalThis as Record<string, any>
const seen = {
  window: typeof global.window,
  document: typeof global.document,
  url: global.location?.href
}
// another file of the same worker would see it
global.etestDomMark = (global.etestDomMark ?? 0) + 1

export default Test.root({ layer: TestServices.live })([
  Test.test(`seen: ${JSON.stringify(seen)}`)(Effect.void),
  Test.test(`mark: ${global.etestDomMark}`)(Effect.void),
  // the runtime's timers still run the executor's timeouts
  Test.test({ label: "times out", timeout: Duration.millis(50) })(Effect.never),
  Test.test("a sleep ends")(Effect.sleep(Duration.millis(5))),
  Test.test("the DOM works")(Effect.sync(() => {
    const element = global.document.createElement("p")
    element.textContent = "hello"
    global.document.body.append(element)
    Assert.strictEquals(global.document.body.innerHTML, "<p>hello</p>")
    Assert.strictEquals(element instanceof global.HTMLElement, true)
    // the window is the global
    Assert.strictEquals(global.window, globalThis)
    Assert.strictEquals(global.self, globalThis)
    Assert.strictEquals(global.document.defaultView, globalThis)
  })),
  Test.test("storage works")(Effect.sync(() => {
    global.localStorage.setItem("key", "value")
    Assert.strictEquals(global.localStorage.getItem("key"), "value")
  }))
])
