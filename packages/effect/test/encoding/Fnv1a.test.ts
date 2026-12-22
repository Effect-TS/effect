import { assert, it } from "@effect/vitest"
import { Fnv1a } from "effect/encoding"

// The outputs are a permanent contract: never update these expected values.
it("Fnv1a matches known vectors", () => {
  assert.strictEqual(Fnv1a.hash32("é"), 0x1e9de8c1)
  assert.strictEqual(Fnv1a.hash32("bar", Fnv1a.hash32("foo")), 0xbf9cf968)
  assert.strictEqual(Fnv1a.hash64(new Uint8Array([0xc3, 0xa9])), 0x0ac21707b7181e01n)
  assert.strictEqual(Fnv1a.hash64("bar", Fnv1a.hash64("foo")), 0x85944171f73967e8n)
})
