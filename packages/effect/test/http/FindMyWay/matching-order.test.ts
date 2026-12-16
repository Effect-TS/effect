import { it } from "@effect/vitest"
import { FindMyWay as Router } from "effect/http"
import { Assert } from "effect/testing"

it("Matching order", () => {
  const router = Router.make<boolean>()

  router.on("GET", "/foo/bar/*", true)
  router.on("GET", "/foo/:param/static", true)

  Assert.equals(router.find("GET", "/foo/bar/static")?.params, {
    "*": "static"
  })
  Assert.equals(router.find("GET", "/foo/value/static")?.params, {
    param: "value"
  })
})
