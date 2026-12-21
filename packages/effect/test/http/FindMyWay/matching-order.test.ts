import { assert, it } from "@effect/vitest"
import { FindMyWay as Router } from "effect/http"

it("Matching order", () => {
  const router = Router.make<boolean>()

  router.on("GET", "/foo/bar/*", true)
  router.on("GET", "/foo/:param/static", true)

  assert.deepStrictEqual(router.find("GET", "/foo/bar/static")?.params, {
    "*": "static"
  })
  assert.deepStrictEqual(router.find("GET", "/foo/value/static")?.params, {
    param: "value"
  })
})

it("Direct static route lookup preserves normalization and delimiter semantics", () => {
  const router = Router.make<string>()

  router.on("GET", "/health", "health")
  router.on("GET", "/api/v1/items", "items")
  router.on("GET", "/a;b", "semicolon")
  router.on("GET", "/a", "before-semicolon")

  assert.strictEqual(router.find("GET", "/health")?.handler, "health")
  assert.deepStrictEqual(router.find("GET", "/health")?.searchParams, {})
  assert.strictEqual(router.find("GET", "/HEALTH/")?.handler, "health")
  assert.deepStrictEqual(router.find("GET", "/api/v1/items?limit=10")?.searchParams, { limit: "10" })
  assert.strictEqual(router.find("GET", "/api//v1/items")?.handler, "items")
  assert.strictEqual(router.find("GET", "/a;b")?.handler, "before-semicolon")
})
