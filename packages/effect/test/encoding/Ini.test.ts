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

  it("replaces scalar and array values with matching sections and merges repeated sections", () => {
    assert.deepStrictEqual(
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

  it("keeps a nested section listed before its parent", () => {
    const expected = { server: { tls: { port: "443", cert: { path: "/etc/cert.pem" } } } }
    const child = "[server.tls.cert]\npath=/etc/cert.pem\n"
    const parent = "[server.tls]\nport=443\n"
    assert.deepStrictEqual(Ini.parse(parent + child), expected)
    assert.deepStrictEqual(Ini.parse(child + parent), expected)
  })

  it("keeps the last of two sections that differ only by a skipped __proto__ part", () => {
    assert.deepStrictEqual(Ini.parse("[a.__proto__.b]\nx=1\n[a.b]\nx=2\n"), { a: { b: { x: "2" } } })
  })
})
