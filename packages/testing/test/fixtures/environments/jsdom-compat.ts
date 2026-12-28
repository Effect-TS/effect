import * as Jsdom from "@effect/testing/Jsdom"
import { Effect } from "effect"
import { Assert, Test, TestServices } from "effect/testing"

export default Test.root({ layer: TestServices.live, concurrency: 1 })([
  Test.test("signals")(
    Effect.sync(() => {
      const button = document.createElement("button")
      const controller = new AbortController()
      let calls = 0
      button.addEventListener("click", () => calls++, { signal: AbortSignal.abort() })
      button.addEventListener("click", () => calls++, { signal: controller.signal })
      button.click()
      controller.abort()
      button.click()
      Assert.strictEquals(calls, 1)
    }).pipe(Effect.provide(Jsdom.layer()))
  ),
  Test.test("multipart")(
    Effect.promise(async () => {
      const data = new FormData()
      data.append("file", new File(["payload"], "input.txt", { type: "text/plain" }))
      data.append("file", "second")
      const text = await new Request("https://example.test/", { method: "POST", body: data }).text()
      Assert.includes(text, "filename=\"input.txt\"")
      Assert.includes(text, "Content-Type: text/plain")
      Assert.includes(text, "payload")
      Assert.includes(text, "second")
    }).pipe(Effect.provide(Jsdom.layer()))
  ),
  Test.test("resources")(function*() {
    const { requestInterceptor } = yield* Effect.promise(() => import("jsdom" as string))
    let read = false
    const resources = {
      get interceptors() {
        read = true
        return [requestInterceptor(() => new Response("mock response"))]
      }
    }
    yield* Effect.promise(async () => {
      Assert.strictEquals(navigator.userAgent, "test-agent")
      Assert.isTrue(read)
      // Bun's built-in undici bypasses jsdom's dispatcher even without the adapter.
      if ("Bun" in globalThis) return
      const text = await new Promise<string>((resolve, reject) => {
        const request = new XMLHttpRequest()
        request.open("GET", "/fixture")
        request.onload = () => resolve(request.responseText)
        request.onerror = () => reject(new Error("resource interception failed"))
        request.send()
      })
      Assert.strictEquals(text, "mock response")
    }).pipe(Effect.provide(Jsdom.layer({ resources, userAgent: "test-agent" })))
  })
])
