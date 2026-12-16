import { Option } from "effect"
import { pipe } from "effect/Function"
import * as S from "effect/String"
import { Assert } from "effect/testing"
import { describe, it } from "vitest"

describe("String", () => {
  describe("String (constructor)", () => {
    it("converts values to strings", () => {
      Assert.strictEquals(S.String(123), "123")
      Assert.strictEquals(S.String(true), "true")
      Assert.strictEquals(S.String(null), "null")
    })
  })

  describe("isString", () => {
    it("returns true for strings", () => {
      Assert.isTrue(S.isString("hello"))
      Assert.isTrue(S.isString(""))
    })

    it("returns false for non-strings", () => {
      Assert.isFalse(S.isString(1))
      Assert.isFalse(S.isString(null))
      Assert.isFalse(S.isString(undefined))
      Assert.isFalse(S.isString(true))
      Assert.isFalse(S.isString({}))
    })
  })

  describe("Order", () => {
    it("compares strings lexicographically", () => {
      Assert.strictEquals(S.Order("apple", "banana"), -1)
      Assert.strictEquals(S.Order("banana", "apple"), 1)
      Assert.strictEquals(S.Order("apple", "apple"), 0)
    })

    it("compares empty strings", () => {
      Assert.strictEquals(S.Order("", ""), 0)
      Assert.strictEquals(S.Order("", "a"), -1)
      Assert.strictEquals(S.Order("a", ""), 1)
    })
  })

  describe("Equivalence", () => {
    it("returns true for equal strings", () => {
      Assert.isTrue(S.Equivalence("a", "a"))
    })

    it("returns false for different strings", () => {
      Assert.isFalse(S.Equivalence("a", "b"))
    })
  })

  describe("empty", () => {
    it("is the empty string", () => {
      Assert.strictEquals(S.empty, "")
    })
  })

  describe("concat", () => {
    it("data-first", () => {
      Assert.strictEquals(S.concat("hello", " world"), "hello world")
    })

    it("data-last (pipeable)", () => {
      Assert.strictEquals(pipe("hello", S.concat(" world")), "hello world")
    })

    it("concatenates empty strings", () => {
      Assert.strictEquals(S.concat("", ""), "")
      Assert.strictEquals(S.concat("a", ""), "a")
      Assert.strictEquals(S.concat("", "b"), "b")
    })
  })

  describe("toUpperCase", () => {
    it("converts to uppercase", () => {
      Assert.strictEquals(S.toUpperCase("hello"), "HELLO")
    })
  })

  describe("toLowerCase", () => {
    it("converts to lowercase", () => {
      Assert.strictEquals(S.toLowerCase("HELLO"), "hello")
    })
  })

  describe("capitalize", () => {
    it("capitalizes first character", () => {
      Assert.strictEquals(S.capitalize("hello"), "Hello")
    })

    it("handles empty string", () => {
      Assert.strictEquals(S.capitalize(""), "")
    })

    it("expands an eszett", () => {
      Assert.strictEquals(S.capitalize("ß"), "SS")
      Assert.strictEquals(S.capitalize("ßx"), "SSx")
    })

    it("capitalizes an astral letter", () => {
      Assert.strictEquals(S.capitalize("𐐨foo"), "𐐀foo")
      Assert.strictEquals(S.capitalize("\uD801x"), "\uD801x")
    })

    it("leaves an emoji code point unchanged", () => {
      Assert.strictEquals(S.capitalize("😀x"), "😀x")
    })
  })

  describe("uncapitalize", () => {
    it("uncapitalizes first character", () => {
      Assert.strictEquals(S.uncapitalize("Hello"), "hello")
    })

    it("handles empty string", () => {
      Assert.strictEquals(S.uncapitalize(""), "")
    })

    it("preserves rest of string", () => {
      Assert.strictEquals(S.uncapitalize("ABC"), "aBC")
      Assert.strictEquals(S.uncapitalize("AΣ"), "aΣ")
    })

    it("uncapitalizes an astral letter", () => {
      Assert.strictEquals(S.uncapitalize("𐐀FOO"), "𐐨FOO")
    })

    it("expands a dotted capital i", () => {
      Assert.strictEquals(S.uncapitalize("İX"), "i\u0307X")
    })
  })

  describe("replace", () => {
    it("replaces first occurrence", () => {
      Assert.strictEquals(pipe("abab", S.replace("b", "c")), "acab")
      Assert.strictEquals(S.replace("abab", "b", "c"), "acab")
    })

    it("replaces with regex", () => {
      Assert.strictEquals(pipe("abc", S.replace(/b/, "d")), "adc")
    })

    it("returns unchanged if no match", () => {
      Assert.strictEquals(pipe("abc", S.replace("z", "x")), "abc")
    })
  })

  describe("trim", () => {
    it("trims whitespace from both ends", () => {
      Assert.strictEquals(S.trim(" \t\nhello \t\n"), "hello")
    })
  })

  describe("trimStart", () => {
    it("trims leading whitespace", () => {
      Assert.strictEquals(S.trimStart("  hello  "), "hello  ")
    })
  })

  describe("trimEnd", () => {
    it("trims trailing whitespace", () => {
      Assert.strictEquals(S.trimEnd("  hello  "), "  hello")
    })
  })

  describe("slice", () => {
    it("extracts a section", () => {
      Assert.strictEquals(pipe("abcd", S.slice(1, 3)), "bc")
      Assert.strictEquals(S.slice("abcd", 1, 3), "bc")
      Assert.strictEquals(pipe("hello", S.slice(undefined, 2)), "he")
      Assert.strictEquals(S.slice("hello", undefined, 2), "he")
    })

    it("handles negative indices", () => {
      Assert.strictEquals(pipe("hello", S.slice(-3)), "llo")
    })

    it("no arguments returns full string", () => {
      Assert.strictEquals(pipe("hello", S.slice()), "hello")
      Assert.strictEquals(S.slice("hello"), "hello")
    })
  })

  describe("hasNonWhitespace", () => {
    it("requires a character that trim does not remove", () => {
      Assert.isFalse(S.hasNonWhitespace(""))
      Assert.isFalse(S.hasNonWhitespace(" \t\n\r\v\f"))
      Assert.isFalse(S.hasNonWhitespace("\u00a0\u1680\u2000\u2028\u2029\u202f\u205f\u3000\ufeff"))
      Assert.isTrue(S.hasNonWhitespace("  a  "))
      Assert.isTrue(S.hasNonWhitespace("\u200b"))
      Assert.isTrue(S.hasNonWhitespace("\u0085"))
    })
  })

  describe("isEmpty", () => {
    it("returns true for empty string", () => {
      Assert.isTrue(S.isEmpty(""))
    })

    it("returns false for non-empty string", () => {
      Assert.isFalse(S.isEmpty("a"))
      Assert.isFalse(S.isEmpty(" "))
    })
  })

  describe("isNonEmpty", () => {
    it("returns true for non-empty string", () => {
      Assert.isTrue(S.isNonEmpty("a"))
    })

    it("returns false for empty string", () => {
      Assert.isFalse(S.isNonEmpty(""))
    })
  })

  describe("length", () => {
    it("returns string length", () => {
      Assert.strictEquals(S.length("abc"), 3)
    })
  })

  describe("split", () => {
    it("splits by string separator (data-last)", () => {
      Assert.equals(pipe("a,b,c", S.split(",")), ["a", "b", "c"])
    })

    it("splits by string separator (data-first)", () => {
      Assert.equals(S.split("hello,world", ","), ["hello", "world"])
    })

    it("splits by empty string", () => {
      Assert.equals(pipe("abc", S.split("")), ["a", "b", "c"])
    })

    it("splits empty string by empty string", () => {
      Assert.equals(pipe("", S.split("")), [""])
    })

    it("splits by regex", () => {
      Assert.equals(pipe("a1b2c", S.split(/\d/)), ["a", "b", "c"])
    })
  })

  describe("includes", () => {
    it("returns true when substring found", () => {
      Assert.isTrue(pipe("hello world", S.includes("world")))
      Assert.isTrue(S.includes("hello world", "world"))
    })

    it("returns false when substring not found", () => {
      Assert.isFalse(pipe("hello world", S.includes("foo")))
    })

    it("starts searching at the given position", () => {
      Assert.isFalse(pipe("hello", S.includes("hel", 1)))
      Assert.isTrue(pipe("hello", S.includes("ell", 1)))
      Assert.isTrue(pipe("hello", S.includes("hel", undefined)))
      Assert.isFalse(S.includes("hello", "hel", 1))
    })
  })

  describe("startsWith", () => {
    it("returns true when string starts with search", () => {
      Assert.isTrue(pipe("hello world", S.startsWith("hello")))
      Assert.isTrue(S.startsWith("hello world", "hello"))
    })

    it("returns false when string does not start with search", () => {
      Assert.isFalse(pipe("hello world", S.startsWith("world")))
    })

    it("checks the prefix at the given position", () => {
      Assert.isTrue(pipe("hello world", S.startsWith("world", 6)))
      Assert.isTrue(S.startsWith("hello world", "world", 6))
    })
  })

  describe("endsWith", () => {
    it("returns true when string ends with search", () => {
      Assert.isTrue(pipe("hello world", S.endsWith("world")))
      Assert.isTrue(S.endsWith("hello world", "world"))
    })

    it("returns false when string does not end with search", () => {
      Assert.isFalse(pipe("hello world", S.endsWith("hello")))
    })

    it("checks the suffix at the given end position", () => {
      Assert.isTrue(pipe("hello world", S.endsWith("hello", 5)))
      Assert.isTrue(S.endsWith("hello world", "hello", 5))
    })
  })

  describe("charCodeAt", () => {
    it("returns char code at index (data-first)", () => {
      Assert.some(S.charCodeAt("abc", 1), 98)
    })

    it("returns char code at index (data-last)", () => {
      Assert.some(pipe("abc", S.charCodeAt(0)), 97)
    })

    it("returns none for out of bounds", () => {
      Assert.isNone(S.charCodeAt("abc", 10))
    })
  })

  describe("substring", () => {
    it("extracts characters between indices", () => {
      Assert.strictEquals(pipe("abcd", S.substring(1, 3)), "bc")
      Assert.strictEquals(S.substring("abcd", 1, 3), "bc")
    })

    it("extracts from start to end", () => {
      Assert.strictEquals(pipe("abcd", S.substring(1)), "bcd")
      Assert.strictEquals(S.substring("abcd", 1), "bcd")
    })
  })

  describe("at", () => {
    it("returns character at index", () => {
      Assert.some(pipe("abc", S.at(1)), "b")
    })

    it("returns none for out of bounds", () => {
      Assert.isNone(pipe("abc", S.at(10)))
    })
  })

  describe("charAt", () => {
    it("returns character at index (data-first)", () => {
      Assert.some(S.charAt("abc", 1), "b")
    })

    it("returns character at index (data-last)", () => {
      Assert.some(pipe("abc", S.charAt(1)), "b")
    })

    it("returns none for out of bounds", () => {
      Assert.isNone(S.charAt("abc", 10))
    })
  })

  describe("codePointAt", () => {
    it("returns code point at index", () => {
      Assert.some(pipe("abc", S.codePointAt(1)), 98)
    })

    it("returns none for out of bounds", () => {
      Assert.isNone(pipe("abc", S.codePointAt(10)))
    })

    it("handles surrogate pairs", () => {
      Assert.some(pipe("𝟘", S.codePointAt(0)), 120792)
    })
  })

  describe("indexOf", () => {
    it("returns index of first occurrence", () => {
      Assert.some(pipe("abbbc", S.indexOf("b")), 1)
      Assert.some(S.indexOf("abbbc", "b"), 1)
    })

    it("starts searching at position", () => {
      Assert.some(pipe("ababa", S.indexOf("a", 1)), 2)
    })

    it("returns none when not found", () => {
      Assert.isNone(pipe("abbbc", S.indexOf("z")))
    })
  })

  describe("lastIndexOf", () => {
    it("returns index of last occurrence", () => {
      Assert.some(pipe("abbbc", S.lastIndexOf("b")), 3)
      Assert.some(S.lastIndexOf("abbbc", "b"), 3)
    })

    it("searches backwards from position", () => {
      Assert.some(pipe("ababa", S.lastIndexOf("a", 3)), 2)
    })

    it("returns none when not found", () => {
      Assert.isNone(pipe("abbbc", S.lastIndexOf("z")))
    })
  })

  describe("localeCompare", () => {
    it("returns ordering", () => {
      Assert.strictEquals(pipe("a", S.localeCompare("b")), -1)
      Assert.strictEquals(S.localeCompare("a", "b"), -1)
      Assert.strictEquals(pipe("b", S.localeCompare("a")), 1)
      Assert.strictEquals(pipe("a", S.localeCompare("a")), 0)
    })

    it("forwards locales and options", () => {
      Assert.strictEquals(pipe("ä", S.localeCompare("z", ["de"])), -1)
      Assert.strictEquals(pipe("ä", S.localeCompare("z", ["sv"])), 1)
      Assert.strictEquals(S.localeCompare("ä", "z", ["de"]), -1)
      Assert.strictEquals(S.localeCompare("ä", "z", ["sv"]), 1)
      Assert.strictEquals(pipe("2", S.localeCompare("10", undefined, { numeric: true })), -1)
      Assert.strictEquals(S.localeCompare("2", "10", undefined, { numeric: true }), -1)
    })
  })

  describe("match", () => {
    it("returns matched text and native match metadata", () => {
      const result = pipe("hello", S.match(/l+/))
      Assert.ok(Option.isSome(result))
      Assert.strictEquals(result.value[0], "ll")
      const direct = S.match("hello", /l+/)
      Assert.ok(Option.isSome(direct))
      Assert.strictEquals(direct.value[0], "ll")
    })

    it("returns none when the pattern does not match", () => {
      Assert.isNone(pipe("hello", S.match(/x/)))
    })
  })

  describe("matchAll", () => {
    it("returns all matches", () => {
      Assert.strictEquals(Array.from(pipe("hello world", S.matchAll(/l/g))).length, 3)
      Assert.strictEquals(Array.from(S.matchAll("hello world", /l/g)).length, 3)
    })
  })

  describe("normalize", () => {
    it("normalizes with different forms", () => {
      const str = "\u1E9B\u0323"
      Assert.strictEquals(pipe(str, S.normalize("NFD")), "\u017F\u0323\u0307")
      Assert.strictEquals(pipe(str, S.normalize("NFKC")), "\u1E69")
      Assert.strictEquals(pipe(str, S.normalize("NFKD")), "\u0073\u0323\u0307")
    })
  })

  describe("padEnd", () => {
    it("pads from end with spaces", () => {
      Assert.strictEquals(pipe("a", S.padEnd(5)), "a    ")
      Assert.strictEquals(S.padEnd("a", 5), "a    ")
    })

    it("pads from end with fill string", () => {
      Assert.strictEquals(pipe("a", S.padEnd(5, "_")), "a____")
      Assert.strictEquals(S.padEnd("a", 5, "_"), "a____")
    })

    it("does not truncate if already longer", () => {
      Assert.strictEquals(pipe("hello", S.padEnd(3)), "hello")
    })
  })

  describe("isWellFormed", () => {
    it.each([
      ["", true],
      ["abc", true],
      ["\uD83D\uDE00", true],
      ["\uD800", false],
      ["a\uDC00b", false],
      ["\uDE00\uD83D", false]
    ])("%j → %s", (input, expected) => {
      Assert.strictEquals(S.isWellFormed(input), expected)
    })
  })

  describe("toWellFormed", () => {
    it.each([
      ["", ""],
      ["abc", "abc"],
      ["\uD83D\uDE00", "\uD83D\uDE00"],
      ["\uD800", "\uFFFD"],
      ["a\uDC00b", "a\uFFFDb"],
      ["\uDE00\uD83D", "\uFFFD\uFFFD"]
    ])("%j → %j", (input, expected) => {
      Assert.strictEquals(S.toWellFormed(input), expected)
    })
  })

  describe("padStart", () => {
    it("pads from start with spaces", () => {
      Assert.strictEquals(pipe("a", S.padStart(5)), "    a")
      Assert.strictEquals(S.padStart("a", 5), "    a")
    })

    it("pads from start with fill string", () => {
      Assert.strictEquals(pipe("a", S.padStart(5, "_")), "____a")
      Assert.strictEquals(S.padStart("a", 5, "_"), "____a")
    })

    it("does not truncate if already longer", () => {
      Assert.strictEquals(pipe("hello", S.padStart(3)), "hello")
    })
  })

  describe("repeat", () => {
    it("repeats the string", () => {
      Assert.strictEquals(pipe("ab", S.repeat(3)), "ababab")
      Assert.strictEquals(S.repeat("ab", 3), "ababab")
      Assert.strictEquals(pipe("ab", S.repeat(1.5)), "ab")
    })

    it("returns an empty string for non-positive or NaN counts", () => {
      Assert.strictEquals(pipe("ab", S.repeat(0)), "")
      Assert.strictEquals(pipe("ab", S.repeat(-1)), "")
      Assert.strictEquals(pipe("ab", S.repeat(Number.NaN)), "")
    })
  })

  describe("replaceAll", () => {
    it("replaces all occurrences with string", () => {
      Assert.strictEquals(pipe("ababb", S.replaceAll("b", "c")), "acacc")
      Assert.strictEquals(S.replaceAll("ababb", "b", "c"), "acacc")
    })

    it("replaces all occurrences with regex", () => {
      Assert.strictEquals(pipe("ababb", S.replaceAll(/b/g, "c")), "acacc")
    })
  })

  describe("search", () => {
    it("returns index on match (data-first)", () => {
      Assert.some(S.search("ababb", "b"), 1)
    })

    it("returns index on match (data-last)", () => {
      Assert.some(pipe("ababb", S.search("b")), 1)
    })

    it("returns none when not found", () => {
      Assert.isNone(S.search("ababb", "d"))
    })

    it("works with regex", () => {
      Assert.some(S.search("ababb", /bb/), 3)
    })
  })

  describe("toLocaleLowerCase", () => {
    it("converts to locale lowercase", () => {
      Assert.strictEquals(pipe("ABC", S.toLocaleLowerCase()), "abc")
    })

    it("applies locale-specific rules", () => {
      Assert.strictEquals(pipe("\u0130", S.toLocaleLowerCase("tr")), "i")
      Assert.strictEquals(pipe("I", S.toLocaleLowerCase("tr")), "\u0131")
    })
  })

  describe("toLocaleUpperCase", () => {
    it("converts to locale uppercase", () => {
      Assert.strictEquals(pipe("abc", S.toLocaleUpperCase()), "ABC")
    })

    it("applies locale-specific rules", () => {
      Assert.strictEquals(pipe("i\u0307", S.toLocaleUpperCase("lt-LT")), "I")
      Assert.strictEquals(pipe("i", S.toLocaleUpperCase("tr")), "\u0130")
    })
  })

  describe("takeLeft", () => {
    it("takes n characters from the start (data-first)", () => {
      Assert.strictEquals(S.takeLeft("Hello World", 5), "Hello")
      Assert.strictEquals(S.takeLeft("abc", 1.5), "a")
    })

    it("takes n characters from the start (data-last)", () => {
      Assert.strictEquals(pipe("Hello World", S.takeLeft(5)), "Hello")
    })

    it("returns whole string if n > length", () => {
      Assert.strictEquals(S.takeLeft("abc", 10), "abc")
    })

    it("returns an empty string for non-positive or NaN counts", () => {
      Assert.strictEquals(S.takeLeft("abc", 0), "")
      Assert.strictEquals(S.takeLeft("abc", -1), "")
      Assert.strictEquals(S.takeLeft("abc", Number.NaN), "")
    })
  })

  describe("takeRight", () => {
    it("takes n characters from the end (data-first)", () => {
      Assert.strictEquals(S.takeRight("Hello World", 5), "World")
      Assert.strictEquals(S.takeRight("abc", 1.5), "c")
    })

    it("takes n characters from the end (data-last)", () => {
      Assert.strictEquals(pipe("Hello World", S.takeRight(5)), "World")
    })

    it("returns whole string if n > length", () => {
      Assert.strictEquals(S.takeRight("abc", 10), "abc")
    })

    it("returns an empty string for non-positive or NaN counts", () => {
      Assert.strictEquals(S.takeRight("abc", 0), "")
      Assert.strictEquals(S.takeRight("abc", -1), "")
      Assert.strictEquals(S.takeRight("abc", Number.NaN), "")
    })
  })

  describe("linesIterator", () => {
    it("yields lines without separators", () => {
      Assert.equals(Array.from(S.linesIterator("hello\nworld\n")), ["hello", "world"])
    })

    it("handles CRLF", () => {
      Assert.equals(Array.from(S.linesIterator("a\r\nb\r\n")), ["a", "b"])
    })

    it("handles single line without newline", () => {
      Assert.equals(Array.from(S.linesIterator("hello")), ["hello"])
    })

    it("handles empty string", () => {
      Assert.equals(Array.from(S.linesIterator("")), [])
    })

    it("resumes iteration from the current position", () => {
      const iterator = S.linesIterator("a\nb\nc")

      Assert.equals(iterator.next(), { done: false, value: "a" })
      Assert.equals(Array.from(iterator), ["b", "c"])
      Assert.equals(Array.from(iterator), [])
    })
  })

  describe("linesWithSeparators", () => {
    it("yields lines with separators", () => {
      Assert.equals(Array.from(S.linesWithSeparators("hello\nworld\n")), ["hello\n", "world\n"])
    })

    it("handles CRLF", () => {
      Assert.equals(Array.from(S.linesWithSeparators("a\r\nb\r\n")), ["a\r\n", "b\r\n"])
    })

    it("handles line without trailing newline", () => {
      Assert.equals(Array.from(S.linesWithSeparators("hello")), ["hello"])
    })
  })

  describe("stripMargin", () => {
    it("strips | margin", () => {
      Assert.strictEquals(S.stripMargin("  |hello\n  |world"), "hello\nworld")
    })
  })

  describe("stripMarginWith", () => {
    it("strips custom margin character (data-first)", () => {
      Assert.strictEquals(S.stripMarginWith("  #hello\n  #world", "#"), "hello\nworld")
    })

    it("strips custom margin character (data-last)", () => {
      Assert.strictEquals(pipe("  #hello\n  #world", S.stripMarginWith("#")), "hello\nworld")
    })

    it("leaves lines without margin unchanged", () => {
      Assert.strictEquals(S.stripMarginWith("no margin\n  |yes", "|"), "no margin\nyes")
    })
  })

  describe("snakeToCamel", () => {
    it("converts snake_case to camelCase", () => {
      Assert.strictEquals(S.snakeToCamel("hello_world"), "helloWorld")
      Assert.strictEquals(S.snakeToCamel("foo_bar_baz"), "fooBarBaz")
    })

    it("handles single word", () => {
      Assert.strictEquals(S.snakeToCamel("hello"), "hello")
    })

    it("handles an empty string", () => {
      Assert.strictEquals(S.snakeToCamel(""), "")
    })

    it("handles trailing and separator-only inputs", () => {
      Assert.strictEquals(S.snakeToCamel("foo_"), "foo")
      Assert.strictEquals(S.snakeToCamel("__"), "")
    })
  })

  describe("snakeToPascal", () => {
    it("converts snake_case to PascalCase", () => {
      Assert.strictEquals(S.snakeToPascal("hello_world"), "HelloWorld")
      Assert.strictEquals(S.snakeToPascal("foo_bar_baz"), "FooBarBaz")
    })

    it("handles an empty string", () => {
      Assert.strictEquals(S.snakeToPascal(""), "")
    })

    it("handles trailing and separator-only inputs", () => {
      Assert.strictEquals(S.snakeToPascal("foo_"), "Foo")
      Assert.strictEquals(S.snakeToPascal("__"), "")
    })
  })

  describe("snakeToKebab", () => {
    it("converts snake_case to kebab-case", () => {
      Assert.strictEquals(S.snakeToKebab("hello_world"), "hello-world")
      Assert.strictEquals(S.snakeToKebab("foo_bar_baz"), "foo-bar-baz")
    })

    it("keeps digits and edge separators", () => {
      Assert.strictEquals(S.snakeToKebab("v2_api"), "v2-api")
      Assert.strictEquals(S.snakeToKebab("foo_"), "foo-")
    })
  })

  describe("camelToSnake", () => {
    it("converts camelCase to snake_case", () => {
      Assert.strictEquals(S.camelToSnake("helloWorld"), "hello_world")
      Assert.strictEquals(S.camelToSnake("fooBarBaz"), "foo_bar_baz")
    })

    it("splits every capital and keeps separators", () => {
      Assert.strictEquals(S.camelToSnake("XMLHttpRequest"), "_x_m_l_http_request")
      Assert.strictEquals(S.camelToSnake("xmlHTTPResponse"), "xml_h_t_t_p_response")
      Assert.strictEquals(S.camelToSnake("field2Value"), "field2_value")
      Assert.strictEquals(S.camelToSnake("foo_"), "foo_")
    })
  })

  describe("pascalToSnake", () => {
    it("converts PascalCase to snake_case", () => {
      Assert.strictEquals(S.pascalToSnake("HelloWorld"), "hello_world")
      Assert.strictEquals(S.pascalToSnake("FooBarBaz"), "foo_bar_baz")
    })

    it("splits every capital", () => {
      Assert.strictEquals(S.pascalToSnake("XMLHttpRequest"), "x_m_l_http_request")
      Assert.strictEquals(S.pascalToSnake("field2Value"), "field2_value")
    })
  })

  describe("kebabToSnake", () => {
    it("converts kebab-case to snake_case", () => {
      Assert.strictEquals(S.kebabToSnake("hello-world"), "hello_world")
      Assert.strictEquals(S.kebabToSnake("foo-bar-baz"), "foo_bar_baz")
    })

    it("keeps repeated and edge separators", () => {
      Assert.strictEquals(S.kebabToSnake("--foo--"), "__foo__")
    })
  })

  describe("noCase", () => {
    it("converts to space-separated lowercase by default", () => {
      Assert.strictEquals(S.noCase("helloWorld"), "hello world")
      Assert.strictEquals(S.noCase("HelloWorld"), "hello world")
    })

    it("data-last with options", () => {
      Assert.strictEquals(pipe("helloWorld", S.noCase({ delimiter: "-" })), "hello-world")
    })

    it("uses a custom split regular expression", () => {
      Assert.strictEquals(S.noCase("ab", { splitRegExp: /([a])([b])/g }), "a b")
    })

    it("uses custom split regular expressions", () => {
      Assert.strictEquals(S.noCase("abc", { splitRegExp: [/([a])([b])/g, /([b])([c])/g] }), "a b c")
    })

    it("uses a custom strip regular expression", () => {
      Assert.strictEquals(S.noCase("a_b-c", { stripRegExp: /_/g }), "a b-c")
    })

    it("uses custom strip regular expressions", () => {
      Assert.strictEquals(S.noCase("a_b-c", { stripRegExp: [/_/g, /-/g] }), "a b c")
    })

    it("handles underscores and hyphens", () => {
      Assert.strictEquals(S.noCase("hello_world"), "hello world")
      Assert.strictEquals(S.noCase("hello-world"), "hello world")
    })

    it("splits digit-letter boundaries", () => {
      Assert.strictEquals(S.noCase("field2value"), "field 2 value")
      Assert.strictEquals(S.noCase("field2Value"), "field 2 value")
    })

    it("does not transform a word for inputs without words", () => {
      const parts: Array<string> = []
      const transform = (part: string) => {
        parts.push(part)
        return part
      }
      Assert.strictEquals(S.noCase("", { transform }), "")
      Assert.strictEquals(S.noCase("---", { transform }), "")
      Assert.equals(parts, [])
    })
  })

  describe("pascalCase", () => {
    it("converts to PascalCase", () => {
      Assert.strictEquals(S.pascalCase("hello world"), "HelloWorld")
      Assert.strictEquals(S.pascalCase("hello_world"), "HelloWorld")
      Assert.strictEquals(S.pascalCase("helloWorld"), "HelloWorld")
    })

    it("does not prefix numeric segments with underscores", () => {
      Assert.strictEquals(S.pascalCase("foo 2 bar"), "Foo2Bar")
      Assert.strictEquals(S.pascalCase("api-v2 xml"), "ApiV2Xml")
    })
  })

  describe("camelCase", () => {
    it("converts to camelCase", () => {
      Assert.strictEquals(S.camelCase("hello world"), "helloWorld")
      Assert.strictEquals(S.camelCase("hello_world"), "helloWorld")
      Assert.strictEquals(S.camelCase("HelloWorld"), "helloWorld")
    })

    it("does not prefix numeric segments with underscores", () => {
      Assert.strictEquals(S.camelCase("foo 2 bar"), "foo2Bar")
      Assert.strictEquals(S.camelCase("api-v2 xml"), "apiV2Xml")
    })
  })

  describe("constantCase", () => {
    it("converts to CONSTANT_CASE", () => {
      Assert.strictEquals(S.constantCase("hello world"), "HELLO_WORLD")
      Assert.strictEquals(S.constantCase("helloWorld"), "HELLO_WORLD")
      Assert.strictEquals(S.constantCase("api-v2 xml"), "API_V_2_XML")
    })
  })

  describe("configCase", () => {
    it("converts to CONFIG_CASE", () => {
      Assert.strictEquals(S.configCase("hello world"), "HELLO_WORLD")
      Assert.strictEquals(S.configCase("helloWorld"), "HELLO_WORLD")
      Assert.strictEquals(S.configCase("api-v2 xml"), "API_V2_XML")
      Assert.strictEquals(S.configCase("field2Value"), "FIELD2_VALUE")
    })

    it("is not idempotent", () => {
      Assert.strictEquals(S.configCase("field2value"), "FIELD2VALUE")
      Assert.strictEquals(S.configCase("FIELD2VALUE"), "FIELD2_VALUE")
    })
  })

  describe("kebabCase", () => {
    it("converts to kebab-case", () => {
      Assert.strictEquals(S.kebabCase("hello world"), "hello-world")
      Assert.strictEquals(S.kebabCase("helloWorld"), "hello-world")
    })
  })

  describe("snakeCase", () => {
    it("converts to snake_case", () => {
      Assert.strictEquals(S.snakeCase("hello world"), "hello_world")
      Assert.strictEquals(S.snakeCase("helloWorld"), "hello_world")
    })
  })

  describe("Unicode case conversion", () => {
    it("preserves accented letters at case boundaries", () => {
      Assert.strictEquals(S.camelCase("CaféÜber"), "caféÜber")
    })

    it("preserves caseless letters at number boundaries", () => {
      Assert.strictEquals(S.snakeCase("日本語2テキスト"), "日本語_2_テキスト")
    })

    it("preserves combining marks", () => {
      Assert.strictEquals(S.snakeCase("हिन्दी भाषा"), "हिन्दी_भाषा")
    })

    it("preserves marks at non-ASCII number boundaries", () => {
      Assert.strictEquals(S.snakeCase("cafe\u0301٣\u0308a"), "cafe\u0301_٣\u0308_a")
    })

    it("preserves Unicode config keys without splitting digit groups", () => {
      Assert.strictEquals(S.configCase("café٣Name"), "CAFÉ٣_NAME")
    })

    it("preserves decomposed marks at case boundaries without normalization", () => {
      Assert.strictEquals(S.snakeCase("cafe\u0301Bar"), "cafe\u0301_bar")
      Assert.strictEquals(S.configCase("Ø\u0301Æ\u0301ø"), "Ø\u0301_Æ\u0301Ø")
    })
  })

  describe("ReducerConcat", () => {
    it("combines strings", () => {
      Assert.strictEquals(S.ReducerConcat.combine("a", "b"), "ab")
    })

    it("identity with initialValue", () => {
      Assert.strictEquals(S.ReducerConcat.combine("a", S.ReducerConcat.initialValue), "a")
      Assert.strictEquals(S.ReducerConcat.combine(S.ReducerConcat.initialValue, "a"), "a")
    })
  })
})
