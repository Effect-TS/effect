import { describe, it } from "@effect/vitest"
import * as Ini from "effect/encoding/Ini"
import { Assert } from "effect/testing"

describe("Ini", () => {
  it("parses sections, arrays, and scalar values", () => {
    Assert.equals(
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
    Assert.equals(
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
    Assert.equals(
      Ini.parse("only = \\\n[C:\\]\nkey = yes"),
      { only: "\\", "C:\\": { key: "yes" } }
    )
  })

  it("replaces scalar and array values with matching sections and merges repeated sections", () => {
    Assert.equals(
      Ini.parse(`
a=1
empty=1
items[]=1
parent[]=1

[a]
b=2

[a]
c=3

[empty]

[items]
k=v

[parent.child]
k=v
`),
      {
        a: { b: "2", c: "3" },
        empty: {},
        items: { k: "v" },
        parent: { child: { k: "v" } }
      }
    )
  })
})
