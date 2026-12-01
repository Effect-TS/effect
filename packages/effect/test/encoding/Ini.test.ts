import { assert, describe, it } from "@effect/vitest"
import * as Ini from "effect/encoding/Ini"

describe("Ini", () => {
  it("parses sections, arrays, and scalar values", () => {
    assert.deepStrictEqual(
      Ini.parse(`
enabled=true
missing=null
name=effect
tag[]=one
tag[]=two

[database.pool]
size=10
`),
      {
        enabled: true,
        missing: null,
        name: "effect",
        tag: ["one", "two"],
        database: {
          pool: {
            size: "10"
          }
        }
      }
    )
  })

  it("supports quoted values, comments, and escaped section dots", () => {
    assert.deepStrictEqual(
      Ini.parse(`
plain=value ; comment
quoted="value # retained"
[a\\.b]
key=yes
`),
      {
        plain: "value",
        quoted: "value # retained",
        "a.b": {
          key: "yes"
        }
      }
    )
  })

  it("preserves a trailing backslash in unquoted values and section names", () => {
    assert.deepStrictEqual(
      Ini.parse("only = \\\n[C:\\]\nkey = yes"),
      { only: "\\", "C:\\": { key: "yes" } }
    )
  })

  it.each(
    [
      ["plain string", "a=1\n[a]\nb=2", { a: { b: "2" } }],
      ["bare boolean true", "a\n[a]\nb=2", { a: { b: "2" } }],
      ["falsy boolean false", "a=false\n[a]\nb=2", { a: { b: "2" } }],
      ["quoted number", "a='123'\n[a]\nb=2", { a: { b: "2" } }],
      ["empty section", "a=1\n[a]", { a: {} }],
      ["exact dotted key", "a.b=1\n[a.b]\nx=2", { a: { b: { x: "2" } } }],
      ["toString key", "toString=1\n[toString]\nx=2", { toString: { x: "2" } }]
    ] as const
  )("replaces an earlier scalar with a matching section (%s)", (_, input, expected) => {
    assert.deepStrictEqual(Ini.parse(input), expected)
  })

  it("merges repeated sections with the same name", () => {
    assert.deepStrictEqual(
      Ini.parse("[dup]\na=1\n[dup]\nb=2"),
      { dup: { a: "1", b: "2" } }
    )
  })
})
