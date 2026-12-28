import { Effect } from "effect"
import { Test } from "effect/testing"

const handle = (event: ErrorEvent) => event.preventDefault()
const fire = (message = "window failure") =>
  dispatchEvent(new ErrorEvent("error", { error: new Error(message), cancelable: true }))

export default Test.root([
  Test.test("once")(Effect.sync(() => {
    addEventListener("error", handle, { once: true })
    fire("handled by once")
    fire()
  })),
  Test.test("abort")(Effect.sync(() => {
    const controller = new AbortController()
    addEventListener("error", handle, { signal: controller.signal })
    controller.abort()
    fire()
  })),
  Test.test("duplicate")(Effect.sync(() => {
    addEventListener("error", handle)
    addEventListener("error", handle)
    removeEventListener("error", handle)
    fire()
  })),
  Test.test("handled")(Effect.sync(() => {
    addEventListener("error", handle)
    removeEventListener("error", () => {})
    fire()
  }))
])
