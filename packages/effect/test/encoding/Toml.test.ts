import { describe, it } from "@effect/vitest"
import { Result } from "effect"
import * as Toml from "effect/encoding/Toml"
import { Assert } from "effect/testing"

describe("Toml", () => {
  it("parses tables, dotted keys, arrays, and inline tables", () => {
    Assert.equals(
      Result.getOrThrow(Toml.parse(`
title = "Effect"
ports = [8000, 8001]

[database]
connection.timeout = 30
enabled = true
credentials = { user = "root", roles = ["admin", "writer"] }
`)),
      {
        title: "Effect",
        ports: [8000, 8001],
        database: {
          connection: { timeout: 30 },
          enabled: true,
          credentials: { user: "root", roles: ["admin", "writer"] }
        }
      }
    )
  })

  it("parses arrays of tables and date-time values", () => {
    Assert.equals(
      Result.getOrThrow(Toml.parse(`
[[servers]]
name = "alpha"
started = 2026-08-05T01:02:03Z

[[servers]]
name = "beta"
started = 2026-08-05
`)),
      {
        servers: [
          { name: "alpha", started: new Date("2026-08-05T01:02:03Z") },
          { name: "beta", started: "2026-08-05" }
        ]
      }
    )
  })

  it("parses child tables under distinct array entries", () => {
    Assert.equals(
      Result.getOrThrow(Toml.parse(`
[[servers]]
[servers.tls]

[[servers]]
[servers.tls]
`)),
      { servers: [{ tls: {} }, { tls: {} }] }
    )
  })

  it("parses empty quoted keys", () => {
    Assert.equals(
      Result.getOrThrow(Toml.parse(`"" = 1
nested.'' = 2`)),
      { "": 1, nested: { "": 2 } }
    )
  })

  it("rejects empty bare keys, unterminated keys, and duplicate empty keys", () => {
    Assert.isFailure(Toml.parse(" = 1\n"))
    Assert.isFailure(Toml.parse("a. = 1\n"))
    Assert.isFailure(Toml.parse("\" = 1"))
    Assert.isFailure(Toml.parse("' = 1"))
    Assert.isFailure(Toml.parse(`"" = 1\n'' = 2`))
  })

  it("parses multiline strings and numeric formats", () => {
    Assert.equals(
      Result.getOrThrow(Toml.parse(`
message = """
hello \\
  world"""
hex = 0xDEAD_BEEF
fraction = 1_000.5
limits = [-9_007_199_254_740_991, 9_007_199_254_740_991]
large_float = 1e20
local = 2026-08-05 01:02:03
`)),
      {
        message: "hello world",
        hex: 0xdeadbeef,
        fraction: 1000.5,
        limits: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
        large_float: 1e20,
        local: "2026-08-05T01:02:03"
      }
    )
    for (
      const token of [
        "9007199254740992",
        "-9007199254740992",
        "0x20000000000000",
        "0o400000000000000000",
        "0b100000000000000000000000000000000000000000000000000000"
      ]
    ) {
      const result = Toml.parse(`value = ${token}`)
      Assert.isFailure(result)
      if (Result.isFailure(result)) {
        Assert.includes(result.failure.message, "Integer out of range")
      }
    }
  })

  it.each([
    ["LF", "\nvalue", "value"],
    ["CRLF", "\r\nvalue", "value"],
    ["additional newlines", "\r\n\r\nfirst\r\nsecond", "\r\nfirst\r\nsecond"],
    ["leading whitespace", " \r\nvalue", " \r\nvalue"]
  ])("trims only an immediate opening newline in multiline strings (%s)", (_, content, expected) => {
    Assert.equals(
      Result.getOrThrow(Toml.parse(`basic = """${content}"""\nliteral = '''${content}'''\n`)),
      { basic: expected, literal: expected }
    )
  })

  it("rejects bare carriage returns", () => {
    Assert.equals(Result.getOrThrow(Toml.parse("a = 1 # comment\r\nb = 2")), { a: 1, b: 2 })
    const result = Toml.parse("a = 1 # comment\rb = 2")
    Assert.isFailure(result)
    if (Result.isFailure(result)) {
      Assert.includes(result.failure.message, "Invalid control character")
    }
  })

  it("parses Unicode escapes at the scalar value boundaries", () => {
    Assert.equals(
      Result.getOrThrow(Toml.parse(String.raw`
before = "\uD7FF"
after = "\uE000"
max = "\U0010FFFF"
nul = "\u0000"
`)),
      { before: "\uD7FF", after: "\uE000", max: "\u{10FFFF}", nul: "\u0000" }
    )
  })

  it("rejects raw control characters", () => {
    for (const input of [`"\u0000" = 1`, `key = '\u007F'`, `key = """\u001F"""`, "# comment\r"]) {
      const result = Toml.parse(input)
      Assert.isFailure(result)
      if (Result.isFailure(result)) {
        Assert.includes(result.failure.message, "Invalid control character")
      }
    }
    const result = Toml.parse(`key = "a\u0000"`)
    Assert.isFailure(result)
    if (Result.isFailure(result)) {
      Assert.strictEquals(result.failure.message, "Invalid control character at line 1, column 9")
    }
    Assert.equals(Result.getOrThrow(Toml.parse("key = '''\t\r\n'''\r\n# \t\r\n")), { key: "\t\r\n" })
  })

  it("parses TOML 1.1 inline tables, escapes, and times without seconds", () => {
    Assert.equals(
      Result.getOrThrow(Toml.parse(String.raw`
point = {
  x = 1,   # inline tables may span lines, with comments and a trailing comma
  y = 2,
  nested = {
    z = 3, # comment
  },
}
escape = "\e[0m \x41 \xE9"
multiline = """\x41"""
literal = '\x41'
time = 13:37
local = 1979-05-27T07:32
space = 1979-05-27 07:32
offset = 1979-05-27T07:32Z
`)),
      {
        point: { x: 1, y: 2, nested: { z: 3 } },
        escape: "\u001B[0m A é",
        multiline: "A",
        literal: "\\x41",
        time: "13:37:00",
        local: "1979-05-27T07:32:00",
        space: "1979-05-27T07:32:00",
        offset: new Date("1979-05-27T07:32:00Z")
      }
    )
    for (const input of [String.raw`a = "\xZ1"`, String.raw`a = "\x4"`, "a = { , }", "a = { a = 1,, }", "a = 24:00"]) {
      Assert.isFailure(Toml.parse(input), input)
    }
  })

  it.each([
    String.raw`value = "\uD800"`,
    String.raw`value = "\uDFFF"`,
    String.raw`value = "\uD83D\uDE00"`,
    String.raw`value = "\U00110000"`
  ])("rejects Unicode escapes that are not scalar values: %s", (input) => {
    const result = Toml.parse(input)
    Assert.isFailure(result)
    if (Result.isFailure(result)) {
      Assert.strictEquals(result.failure.message, "Invalid unicode escape at line 1, column 12")
    }
  })

  it.each(["\"", "'"])("preserves up to two closing content quotes in multiline strings (%s)", (quote) => {
    const delimiter = quote.repeat(3)
    Assert.equals(
      Result.getOrThrow(Toml.parse(`empty = ${delimiter}${delimiter}
one = ${delimiter}value${quote}${delimiter}
two = ${delimiter}value${quote}${quote}${delimiter}`)),
      { empty: "", one: `value${quote}`, two: `value${quote}${quote}` }
    )
  })

  it("preserves escaped quotes before multiline closing content quotes", () => {
    Assert.equals(Result.getOrThrow(Toml.parse(String.raw`value = """value\""""""`)), { value: "value\"\"\"" })
  })

  it.each(["\"", "'"])("rejects six or more closing quotes in multiline strings (%s)", (quote) => {
    for (const count of [6, 7]) {
      Assert.isFailure(Toml.parse(`value = ${quote.repeat(3)}value${quote.repeat(count)}`))
    }
  })

  it("rejects duplicate keys", () => {
    const duplicate = Toml.parse("key = 1\nkey = 2\n")
    Assert.isFailure(duplicate)
    if (Result.isFailure(duplicate)) {
      Assert.strictEquals(duplicate.failure.kind, "Decode")
      Assert.strictEquals(duplicate.failure.module, "Toml")
      Assert.strictEquals(duplicate.failure.input, "key = 1\nkey = 2\n")
      Assert.strictEquals(duplicate.failure.message, "Cannot redefine existing key 'key' at line 2, column 8")
    }

    Assert.isFailure(Toml.parse("key = 1__000\n"))
  })

  it("rejects extending inline tables and arrays", () => {
    Assert.isFailure(Toml.parse("point = { x = 1 }\npoint.y = 2\n"))
    Assert.isFailure(Toml.parse("point = { x = 1 }\n[point]\ny = 2\n"))
    Assert.isFailure(Toml.parse("fruits = []\n[[fruits]]\n"))
    Assert.equals(Result.getOrThrow(Toml.parse("t = { a.x = 1, a.y = 2 }\n")), { t: { a: { x: 1, y: 2 } } })
  })

  it("rejects tables defined twice", () => {
    const invalid = [
      "[fruit]\napple.color = \"red\"\n[fruit.apple]\n",
      "[a.b]\n[a]\nb.c = 1\n",
      "[[a]]\n[a]\n"
    ]
    for (const input of invalid) {
      Assert.isFailure(Toml.parse(input))
    }
    Assert.equals(
      Result.getOrThrow(
        Toml.parse("[fruit]\napple.color = \"red\"\napple.taste.sweet = true\n[fruit.apple.texture]\nsmooth = true\n")
      ),
      { fruit: { apple: { color: "red", taste: { sweet: true }, texture: { smooth: true } } } }
    )
  })

  it("rejects out of range dates and times", () => {
    const invalid = [
      "1979-02-30T07:32:00Z",
      "1900-02-29",
      "1979-13-01",
      "24:00:00",
      "07:60:00",
      "07:32:61",
      "1990-12-31T23:59:60Z",
      "1979-05-27T07:32:00+24:00",
      "1979-05-27T07:32:00+00:60"
    ]
    for (const value of invalid) {
      Assert.isFailure(Toml.parse(`a = ${value}`), value)
    }
    Assert.equals(
      Result.getOrThrow(
        Toml.parse("a = 2000-02-29T23:59:59\nb = 1979-05-27T07:32:00+23:59\nc = 1990-12-31T23:59:60\nd = 23:59:60")
      ),
      { a: "2000-02-29T23:59:59", b: new Date("1979-05-26T07:33:00Z"), c: "1990-12-31T23:59:60", d: "23:59:60" }
    )
  })
})
