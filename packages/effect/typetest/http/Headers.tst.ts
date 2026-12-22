import { Headers } from "effect/http"
import { describe, expect, it } from "tstyche"

describe("Headers", () => {
  describe("formatLink", () => {
    it("accepts a collection of LinkInput entries that omit params", () => {
      const links: Array<Headers.LinkInput> = [{ target: "/items?page=2", rel: ["next"] }]
      expect(Headers.formatLink(links)).type.toBe<string>()
    })
  })
})
