import { describe, it } from "@effect/vitest"
import { escapeToken, formatUriFragment, parseUriFragment, unescapeToken } from "effect/JsonPointer"
import { Assert } from "effect/testing"

describe("JsonPointer", () => {
  describe("escapeToken", () => {
    describe("basic escaping", () => {
      it("escapes tilde (~) to ~0", () => {
        Assert.equals(escapeToken("a~b"), "a~0b")
        Assert.equals(escapeToken("~"), "~0")
        Assert.equals(escapeToken("~~"), "~0~0")
      })

      it("escapes forward slash (/) to ~1", () => {
        Assert.equals(escapeToken("a/b"), "a~1b")
        Assert.equals(escapeToken("/"), "~1")
        Assert.equals(escapeToken("//"), "~1~1")
      })

      it("escapes both tilde and slash in same string", () => {
        Assert.equals(escapeToken("a~b/c"), "a~0b~1c")
        Assert.equals(escapeToken("path/to~key"), "path~1to~0key")
        Assert.equals(escapeToken("~a/b~c/d~"), "~0a~1b~0c~1d~0")
      })
    })

    describe("order of operations", () => {
      it("replaces ~ before / to prevent double-escaping", () => {
        const token = "a~b/c"
        const result = escapeToken(token)
        Assert.equals(result, "a~0b~1c")
        Assert.isFalse(result.includes("~0~1"))
        Assert.isFalse(result.includes("~1~0"))
      })

      it("handles ~ followed by / correctly", () => {
        Assert.equals(escapeToken("a~/b"), "a~0~1b")
      })

      it("handles / followed by ~ correctly", () => {
        Assert.equals(escapeToken("a/~b"), "a~1~0b")
      })

      it("handles consecutive special characters", () => {
        Assert.equals(escapeToken("~~"), "~0~0")
        Assert.equals(escapeToken("//"), "~1~1")
        Assert.equals(escapeToken("~/"), "~0~1")
        Assert.equals(escapeToken("/~"), "~1~0")
      })
    })

    describe("edge cases", () => {
      it("returns empty string unchanged", () => {
        Assert.equals(escapeToken(""), "")
        Assert.strictEquals(escapeToken(""), "")
      })

      it("returns input unchanged when no special characters", () => {
        Assert.equals(escapeToken("abc"), "abc")
        Assert.equals(escapeToken("hello world"), "hello world")
        Assert.equals(escapeToken("123"), "123")
      })

      it("handles strings with only tildes", () => {
        Assert.equals(escapeToken("~~~"), "~0~0~0")
        Assert.equals(escapeToken("a~b~c"), "a~0b~0c")
      })

      it("handles strings with only slashes", () => {
        Assert.equals(escapeToken("///"), "~1~1~1")
        Assert.equals(escapeToken("a/b/c"), "a~1b~1c")
      })

      it("handles multiple occurrences of same character", () => {
        Assert.equals(escapeToken("a~b~c~d"), "a~0b~0c~0d")
        Assert.equals(escapeToken("a/b/c/d"), "a~1b~1c~1d")
      })

      it("handles special sequences that could be confused", () => {
        Assert.equals(escapeToken("~01"), "~001")
        Assert.equals(escapeToken("~10"), "~010")
        Assert.equals(escapeToken("~00"), "~000")
        Assert.equals(escapeToken("~11"), "~011")
      })
    })

    describe("unicode and other characters", () => {
      it("passes through unicode characters unchanged", () => {
        Assert.equals(escapeToken("héllo"), "héllo")
        Assert.equals(escapeToken("世界"), "世界")
        Assert.equals(escapeToken("🚀"), "🚀")
      })

      it("passes through other special characters unchanged", () => {
        Assert.equals(escapeToken("a.b"), "a.b")
        Assert.equals(escapeToken("a-b"), "a-b")
        Assert.equals(escapeToken("a_b"), "a_b")
        Assert.equals(escapeToken("a@b"), "a@b")
        Assert.equals(escapeToken("a#b"), "a#b")
        Assert.equals(escapeToken("a$b"), "a$b")
        Assert.equals(escapeToken("a%b"), "a%b")
        Assert.equals(escapeToken("a&b"), "a&b")
        Assert.equals(escapeToken("a*b"), "a*b")
        Assert.equals(escapeToken("a+b"), "a+b")
        Assert.equals(escapeToken("a=b"), "a=b")
        Assert.equals(escapeToken("a?b"), "a?b")
        Assert.equals(escapeToken("a!b"), "a!b")
      })

      it("handles mixed unicode and special characters", () => {
        Assert.equals(escapeToken("héllo~world/test"), "héllo~0world~1test")
        Assert.equals(escapeToken("世界/🌍~key"), "世界~1🌍~0key")
      })
    })

    describe("immutability", () => {
      it("does not mutate input string", () => {
        const original = "a~b/c"
        const originalCopy = "a~b/c"
        escapeToken(original)
        Assert.equals(original, originalCopy)
        Assert.strictEquals(original, originalCopy)
      })

      it("returns a different token value when escaping changes the input", () => {
        const input = "a~b"
        const result = escapeToken(input)
        Assert.strictEquals(result === input, false)
        Assert.equals(result, "a~0b")
      })
    })

    describe("RFC 6901 examples", () => {
      it("handles examples from documentation", () => {
        Assert.equals(escapeToken("name/alias"), "name~1alias")
        Assert.equals(escapeToken("path/to~key"), "path~1to~0key")
      })
    })
  })

  describe("unescapeToken", () => {
    describe("basic unescaping", () => {
      it("unescapes ~0 to ~", () => {
        Assert.equals(unescapeToken("a~0b"), "a~b")
        Assert.equals(unescapeToken("~0"), "~")
        Assert.equals(unescapeToken("~0~0"), "~~")
      })

      it("unescapes ~1 to /", () => {
        Assert.equals(unescapeToken("a~1b"), "a/b")
        Assert.equals(unescapeToken("~1"), "/")
        Assert.equals(unescapeToken("~1~1"), "//")
      })

      it("unescapes both ~0 and ~1 in same string", () => {
        Assert.equals(unescapeToken("a~0b~1c"), "a~b/c")
        Assert.equals(unescapeToken("path~1to~0key"), "path/to~key")
        Assert.equals(unescapeToken("~0a~1b~0c~1d~0"), "~a/b~c/d~")
      })
    })

    describe("order of operations", () => {
      it("replaces ~1 before ~0 to prevent incorrect decoding", () => {
        const token = "a~1b~0c"
        const result = unescapeToken(token)
        Assert.equals(result, "a/b~c")
      })

      it("handles ~01 sequence correctly (unescapes to ~1)", () => {
        Assert.equals(unescapeToken("~01"), "~1")
      })

      it("handles ~10 sequence correctly (unescapes to /0)", () => {
        Assert.equals(unescapeToken("~10"), "/0")
      })

      it("handles ~00 sequence correctly (unescapes to ~0)", () => {
        Assert.equals(unescapeToken("~00"), "~0")
      })

      it("handles ~11 sequence correctly (unescapes to /1)", () => {
        Assert.equals(unescapeToken("~11"), "/1")
      })
    })

    describe("edge cases", () => {
      it("returns empty string unchanged", () => {
        Assert.equals(unescapeToken(""), "")
        Assert.strictEquals(unescapeToken(""), "")
      })

      it("returns input unchanged when no escaped sequences", () => {
        Assert.equals(unescapeToken("abc"), "abc")
        Assert.equals(unescapeToken("hello world"), "hello world")
        Assert.equals(unescapeToken("123"), "123")
      })

      it("handles strings with only ~0 sequences", () => {
        Assert.equals(unescapeToken("~0~0~0"), "~~~")
        Assert.equals(unescapeToken("a~0b~0c"), "a~b~c")
      })

      it("handles strings with only ~1 sequences", () => {
        Assert.equals(unescapeToken("~1~1~1"), "///")
        Assert.equals(unescapeToken("a~1b~1c"), "a/b/c")
      })

      it("handles multiple occurrences of same sequence", () => {
        Assert.equals(unescapeToken("a~0b~0c~0d"), "a~b~c~d")
        Assert.equals(unescapeToken("a~1b~1c~1d"), "a/b/c/d")
      })

      it("decodes escaped sequences at token boundaries and suffixes", () => {
        Assert.equals(unescapeToken("~0"), "~")
        Assert.equals(unescapeToken("~1"), "/")
        Assert.equals(unescapeToken("a~0"), "a~")
        Assert.equals(unescapeToken("a~1"), "a/")
      })
    })

    describe("unicode and other characters", () => {
      it("passes through unicode characters unchanged", () => {
        Assert.equals(unescapeToken("héllo"), "héllo")
        Assert.equals(unescapeToken("世界"), "世界")
        Assert.equals(unescapeToken("🚀"), "🚀")
      })

      it("passes through other special characters unchanged", () => {
        Assert.equals(unescapeToken("a.b"), "a.b")
        Assert.equals(unescapeToken("a-b"), "a-b")
        Assert.equals(unescapeToken("a_b"), "a_b")
        Assert.equals(unescapeToken("a@b"), "a@b")
      })

      it("handles mixed unicode and escaped sequences", () => {
        Assert.equals(unescapeToken("héllo~0world~1test"), "héllo~world/test")
        Assert.equals(unescapeToken("世界~1🌍~0key"), "世界/🌍~key")
      })
    })

    describe("immutability", () => {
      it("does not mutate input string", () => {
        const original = "a~0b~1c"
        const originalCopy = "a~0b~1c"
        unescapeToken(original)
        Assert.equals(original, originalCopy)
        Assert.strictEquals(original, originalCopy)
      })

      it("returns a different token value when unescaping changes the input", () => {
        const input = "a~0b"
        const result = unescapeToken(input)
        Assert.strictEquals(result === input, false)
        Assert.equals(result, "a~b")
      })
    })

    describe("RFC 6901 examples", () => {
      it("handles examples from documentation", () => {
        Assert.equals(unescapeToken("name~1alias"), "name/alias")
        Assert.equals(unescapeToken("path~1to~0key"), "path/to~key")
      })
    })
  })

  describe("parseUriFragment", () => {
    it("parses the document root", () => {
      Assert.equals(parseUriFragment(""), [])
      Assert.equals(parseUriFragment("#"), [])
    })

    it("decodes percent-encoding before splitting tokens", () => {
      Assert.equals(parseUriFragment("#/definitions/a%20b"), ["definitions", "a b"])
      Assert.equals(parseUriFragment("#%2Fdefinitions%2FValue"), ["definitions", "Value"])
      Assert.equals(parseUriFragment("#/definitions/a%25b"), ["definitions", "a%b"])
      Assert.equals(parseUriFragment("#/definitions/caf%C3%A9"), ["definitions", "café"])
    })

    it("distinguishes encoded separators from escaped slashes", () => {
      Assert.equals(parseUriFragment("#/$defs/Box%2Fproperties%2Fvalue"), [
        "$defs",
        "Box",
        "properties",
        "value"
      ])
      Assert.equals(parseUriFragment("#/$defs/Box~1properties~1value"), [
        "$defs",
        "Box/properties/value"
      ])
      Assert.equals(parseUriFragment("#/$defs/Box%7E1properties%7E1value"), [
        "$defs",
        "Box/properties/value"
      ])
    })

    it("rejects invalid fragments", () => {
      Assert.isUndefined(parseUriFragment("/a"))
      Assert.isUndefined(parseUriFragment("#/%"))
      Assert.isUndefined(parseUriFragment("#/%FF"))
      Assert.isUndefined(parseUriFragment("#/a b"))
      Assert.isUndefined(parseUriFragment("#/a#b"))
      Assert.isUndefined(parseUriFragment("#/a\\b"))
      Assert.isUndefined(parseUriFragment("#/café"))
      Assert.isUndefined(parseUriFragment(`#/${String.fromCharCode(0xd800)}`))
      Assert.isUndefined(parseUriFragment("#/a~2b"))
      Assert.isUndefined(parseUriFragment("#/a~"))
    })
  })

  describe("formatUriFragment", () => {
    it("formats the document root", () => {
      Assert.strictEquals(formatUriFragment([]), "#")
    })

    it("applies JSON Pointer escaping before URI percent-encoding", () => {
      Assert.strictEquals(
        formatUriFragment(["$defs", "a b", "a%b", "a/b", "café", "a#b"]),
        "#/$defs/a%20b/a%25b/a~1b/caf%C3%A9/a%23b"
      )
    })

    it("round trips path tokens", () => {
      const paths = [
        [],
        [""],
        ["$defs", "Rate%"],
        ["a/b", "c~d"],
        ["!$&'()*+,;=:@?"],
        ["café", "世界", "🚀"]
      ]
      for (const path of paths) {
        Assert.equals(parseUriFragment(formatUriFragment(path)), path)
      }
    })

    it("throws for unpaired surrogates", () => {
      const path = [String.fromCharCode(0xd800)]
      let error: unknown
      try {
        formatUriFragment(path)
      } catch (cause) {
        error = cause
      }
      Assert.strictEquals(error instanceof URIError, true)
    })
  })

  describe("round-trip", () => {
    it("unescapeToken(escapeToken(token)) === token for basic cases", () => {
      const cases = [
        "abc",
        "a~b",
        "a/b",
        "a~b/c",
        "path/to~key",
        "name/alias",
        "~",
        "/",
        "~~",
        "//",
        "~/",
        "/~"
      ]

      for (const token of cases) {
        const escaped = escapeToken(token)
        const unescaped = unescapeToken(escaped)
        Assert.equals(unescaped, token, `Failed for token: ${token}`)
      }
    })

    it("unescapeToken(escapeToken(token)) === token for edge cases", () => {
      const cases = [
        "",
        "~01",
        "~10",
        "~00",
        "~11",
        "a~01b",
        "a~10b",
        "a~00b",
        "a~11b"
      ]

      for (const token of cases) {
        const escaped = escapeToken(token)
        const unescaped = unescapeToken(escaped)
        Assert.equals(unescaped, token, `Failed for token: ${token}`)
      }
    })

    it("unescapeToken(escapeToken(token)) === token for unicode", () => {
      const cases = [
        "héllo",
        "世界",
        "🚀",
        "héllo~world/test",
        "世界/🌍~key"
      ]

      for (const token of cases) {
        const escaped = escapeToken(token)
        const unescaped = unescapeToken(escaped)
        Assert.equals(unescaped, token, `Failed for token: ${token}`)
      }
    })

    it("unescapeToken(escapeToken(token)) === token for complex sequences", () => {
      const cases = [
        "a~b/c~d/e",
        "path/to~key/value",
        "~a/b~c/d~",
        "a~/b/c~d",
        "a/~b/c~d"
      ]

      for (const token of cases) {
        const escaped = escapeToken(token)
        const unescaped = unescapeToken(escaped)
        Assert.equals(unescaped, token, `Failed for token: ${token}`)
      }
    })

    it("handles multiple round-trips", () => {
      const token = "a~b/c~d"
      let current = token

      for (let i = 0; i < 5; i++) {
        current = escapeToken(current)
        current = unescapeToken(current)
        Assert.equals(current, token)
      }
    })
  })
})
