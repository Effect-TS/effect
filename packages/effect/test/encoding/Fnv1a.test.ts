import { assert, describe, it } from "@effect/vitest"
import { Fnv1a } from "effect/encoding"

// The outputs are a permanent contract: never update these expected values.
describe("Fnv1a", () => {
  it("hash32 matches known vectors", () => {
    assert.strictEqual(Fnv1a.hash32(""), 0x811c9dc5)
    assert.strictEqual(Fnv1a.hash32("foobar"), 0xbf9cf968)
    assert.strictEqual(Fnv1a.hash32("é"), 0x1e9de8c1)
    assert.strictEqual(Fnv1a.hash32(new Uint8Array([0xc3, 0xa9])), 0x1e9de8c1)
    assert.strictEqual(Fnv1a.hash32("foobar", 0x01000193), 0x1e622b02)
    assert.strictEqual(Fnv1a.hash32("", -1), 0xffffffff)
  })

  it("hash64 matches known vectors", () => {
    assert.strictEqual(Fnv1a.hash64(""), 0xcbf29ce484222325n)
    assert.strictEqual(Fnv1a.hash64("foobar"), 0x85944171f73967e8n)
    assert.strictEqual(Fnv1a.hash64("é"), 0x0ac21707b7181e01n)
    assert.strictEqual(Fnv1a.hash64(new Uint8Array([0xc3, 0xa9])), 0x0ac21707b7181e01n)
    assert.strictEqual(Fnv1a.hash64("bar", Fnv1a.hash64("foo")), 0x85944171f73967e8n)
    assert.strictEqual(Fnv1a.hash64("", -1n), 0xffffffffffffffffn)
  })
})
