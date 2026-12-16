import { it } from "@effect/vitest"
import { FindMyWay as Router } from "effect/http"
import { Assert } from "effect/testing"

it("returns undefined for method names inherited from Object.prototype", () => {
  const router = Router.make<boolean>()
  router.on("GET", "/", true)

  Assert.isUndefined(router.find("constructor", "/"))
})

it("registers QUERY with all", () => {
  const router = Router.make<boolean>()
  router.all("/all", true)

  Assert.strictEquals(router.find("QUERY", "/all")?.handler, true)
})
