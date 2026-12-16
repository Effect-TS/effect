import { describe, it } from "@effect/vitest"
import { Cause, Redacted } from "effect"
import { Url, UrlParams } from "effect/http"
import { Assert } from "effect/testing"
import { vi } from "vitest"

describe("Url", () => {
  const originalHref = "https://example.com/test"
  const testURL = new URL(originalHref)

  const assertUrl = Assert.helper((url: URL, expected: string) => {
    Assert.instanceOf(url, URL)
    Assert.strictEquals(url.href, expected)
  })

  const expectUrl = Assert.helper((updated: URL, expected: string, input = testURL, href = originalHref) => {
    Assert.notStrictEquals(updated, input)
    Assert.strictEquals(input.href, href)
    assertUrl(updated, expected)
  })

  describe("make", () => {
    it("accepts absolute URLs in opaque-origin documents", () => {
      vi.stubGlobal("location", { origin: "null", pathname: "srcdoc", href: "about:srcdoc" })
      try {
        const result = Url.make("https://example.com/api", UrlParams.empty, undefined)
        Assert.isSuccess(result)
        assertUrl(result.success, "https://example.com/api")
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it("appends query parameters and hash", () => {
      const result = Url.make(
        "https://example.com/test?existing=true",
        UrlParams.fromInput([["foo", "bar"], ["foo", "baz"]]),
        "section"
      )
      Assert.isSuccess(result)
      assertUrl(result.success, "https://example.com/test?existing=true&foo=bar&foo=baz#section")
    })

    it("fails when the URL cannot be constructed", () => {
      const result = Url.make("http://%", UrlParams.empty, undefined)

      Assert.isFailure(result)
      Assert.instanceOf(result.failure, Url.UrlError)
    })
  })

  describe("fromString", () => {
    it("parses absolute URLs", () => {
      const url = Url.fromString(originalHref)
      Assert.isSuccess(url)
      assertUrl(url.success, originalHref)
    })

    it("rejects a relative URL without a base", () => {
      const error = Url.fromString("??")
      Assert.isFailure(error)
      Assert.instanceOf(error.failure, Cause.IllegalArgumentError)
      Assert.strictEquals(error.failure.message, "Invalid URL: \"??\"")
    })
  })

  it("mutate", () => {
    expectUrl(
      Url.mutate(testURL, (url) => {
        url.username = "user"
        url.password = "pass"
      }),
      "https://user:pass@example.com/test"
    )
  })

  it("setHash", () => {
    expectUrl(Url.setHash(testURL, "test"), "https://example.com/test#test")
  })

  it("setHost", () => {
    expectUrl(Url.setHost(testURL, "newhost.com"), "https://newhost.com/test")
  })

  it("setHostname", () => {
    expectUrl(Url.setHostname(testURL, "newhostname.com"), "https://newhostname.com/test")
  })

  it("setHref", () => {
    expectUrl(Url.setHref(testURL, "https://newhref.com"), "https://newhref.com/")
  })

  it("setPassword", () => {
    expectUrl(Url.setPassword(testURL, "newpassword"), "https://:newpassword@example.com/test")
  })

  it("setPassword - Redacted", () => {
    expectUrl(Url.setPassword(testURL, Redacted.make("newpassword")), "https://:newpassword@example.com/test")
  })

  it("setPathname", () => {
    expectUrl(Url.setPathname(testURL, "/newpath"), "https://example.com/newpath")
  })

  it("setPort", () => {
    expectUrl(Url.setPort(testURL, "8080"), "https://example.com:8080/test")
    expectUrl(Url.setPort(testURL, 8080), "https://example.com:8080/test")
  })

  it("setProtocol", () => {
    expectUrl(Url.setProtocol(testURL, "http"), "http://example.com/test")
  })

  it("setSearch", () => {
    expectUrl(Url.setSearch(testURL, "?key=value"), "https://example.com/test?key=value")
  })

  it("setUsername", () => {
    expectUrl(Url.setUsername(testURL, "newuser"), "https://newuser@example.com/test")
  })

  it("modifyUrlParams", () => {
    expectUrl(
      Url.modifyUrlParams(testURL, UrlParams.append("key", "value")),
      "https://example.com/test?key=value"
    )
  })

  it("urlParams", () => {
    const params = Url.urlParams(new URL("https://example.com?foo=bar&baz=qux"))
    Assert.equals(params, UrlParams.fromInput([["foo", "bar"], ["baz", "qux"]]))
  })

  it("setUrlParams", () => {
    const href = "https://example.com/?foo=bar&a=b"
    const url = new URL(href)
    const newParams = UrlParams.fromInput([["foo", "bar2"], ["baz", "qux"]])
    const updatedUrl = Url.setUrlParams(url, newParams)
    expectUrl(updatedUrl, "https://example.com/?foo=bar2&baz=qux", url, href)
  })
})
