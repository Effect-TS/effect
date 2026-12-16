import { it } from "@effect/vitest"
import { FindMyWay as Router } from "effect/http"
import { Assert } from "effect/testing"

it("Test route with optional parameter", () => {
  const router = Router.make<boolean>()

  router.on("GET", "/a/:param/b/:optional?", true)

  Assert.equals(router.find("GET", "/a/foo-bar/b")?.params, {
    param: "foo-bar"
  })
  Assert.equals(router.find("GET", "/a/foo-bar/b/foo")?.params, {
    param: "foo-bar",
    optional: "foo"
  })
})

it("Test for duplicate route with optional param", () => {
  const router = Router.make<boolean>()
  router.on("GET", "/foo/:bar?", true)
  Assert.throws(() => router.on("GET", "/foo", true))
})

it("Test for param with ? not at the end", () => {
  const router = Router.make<boolean>()

  Assert.throws(() => router.on("GET", "/foo/:bar?/baz", true))
})

it("Multi parametric route with optional param", () => {
  const router = Router.make<boolean>()

  router.on("GET", "/a/:p1-:p2?", true)

  Assert.equals(router.find("GET", "/a/foo-bar-baz")?.params, {
    p1: "foo-bar",
    p2: "baz"
  })
  Assert.equals(router.find("GET", "/a")?.params, {})
})

it("Optional parameter at root", () => {
  const router = Router.make<boolean>()

  router.on("GET", "/:optional?", true)

  Assert.equals(router.find("GET", "/")?.params, {})
  Assert.equals(router.find("GET", "/foo")?.params, {
    optional: "foo"
  })
})

it("Optional Parameter with ignoreTrailingSlash = true", () => {
  const router = Router.make<boolean>({
    ignoreTrailingSlash: true,
    ignoreDuplicateSlashes: false
  })

  router.on("GET", "/test/hello/:optional?", true)

  Assert.equals(router.find("GET", "/test/hello/")?.params, {})
  Assert.equals(router.find("GET", "/test/hello")?.params, {})
  Assert.equals(router.find("GET", "/test/hello/foo")?.params, {
    optional: "foo"
  })
  Assert.equals(router.find("GET", "/test/hello/foo/")?.params, {
    optional: "foo"
  })
})

it("Optional Parameter with ignoreTrailingSlash = false", () => {
  const router = Router.make<boolean>({
    ignoreTrailingSlash: false,
    ignoreDuplicateSlashes: false
  })

  router.on("GET", "/test/hello/:optional?", true)

  Assert.equals(router.find("GET", "/test/hello/")?.params, {
    optional: ""
  })
  Assert.equals(router.find("GET", "/test/hello")?.params, {})
  Assert.equals(router.find("GET", "/test/hello/foo")?.params, {
    optional: "foo"
  })
  Assert.isUndefined(router.find("GET", "/test/hello/foo/"))
})

it("Optional Parameter with ignoreDuplicateSlashes = true", () => {
  const router = Router.make<boolean>({
    ignoreDuplicateSlashes: true
  })

  router.on("GET", "/test/hello/:optional?", true)

  Assert.equals(router.find("GET", "/test//hello")?.params, {})
  Assert.equals(router.find("GET", "/test/hello")?.params, {})
  Assert.equals(router.find("GET", "/test/hello/foo")?.params, {
    optional: "foo"
  })
  Assert.equals(router.find("GET", "/test//hello//foo")?.params, {
    optional: "foo"
  })
})

it("Optional Parameter with ignoreDuplicateSlashes = false", () => {
  const router = Router.make<boolean>({
    ignoreDuplicateSlashes: false
  })

  router.on("GET", "/test/hello/:optional?", true)

  Assert.isUndefined(router.find("GET", "/test//hello"))
  Assert.equals(router.find("GET", "/test/hello")?.params, {})
  Assert.equals(router.find("GET", "/test/hello/foo")?.params, {
    optional: "foo"
  })
  Assert.isUndefined(router.find("GET", "/test//hello//foo"))
})
