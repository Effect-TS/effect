import { RegistryContext, useAtomValue } from "@effect/atom-solid"
import { assert, describe, it, vi } from "@effect/vitest"
import { isServer, renderToStream } from "@solidjs/web"
import { Atom, AtomRegistry } from "effect/reactivity"
import { createComponent, createMemo } from "solid-js"

describe("atom-solid on the server", () => {
  // Solid reports a signal write once per process, so a second test checking
  // for it here could never fail.
  it("does not write a signal when an atom changes during a render", async () => {
    assert.isTrue(isServer)
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const registry = AtomRegistry.make()
      const atom = Atom.make("before")
      const Child = () => {
        const value = useAtomValue(() => atom)
        // Changes the atom while the response is still open.
        const done = createMemo(() =>
          Promise.resolve().then(() => {
            registry.set(atom, "after")
            return "done"
          })
        )
        return [value, done] as any
      }
      const html = await renderToStream(() =>
        createComponent(RegistryContext, {
          value: registry,
          get children() {
            return createComponent(Child, {})
          }
        })
      )
      assert.include(html, "before")
      assert.include(html, "done")
      assert.strictEqual(registry.get(atom), "after")
      assert.deepStrictEqual(warn.mock.calls, [])
    } finally {
      warn.mockRestore()
    }
  })
})
