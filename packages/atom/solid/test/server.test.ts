import { useAtom, useAtomRef, useAtomValue } from "@effect/atom-solid"
import { assert, describe, it, vi } from "@effect/vitest"
import { Atom, AtomRef } from "effect/reactivity"
import { type Accessor, createRoot } from "solid-js"
import { makeRegistry, provideRegistry } from "./utils/solid.ts"

describe("atom-solid on the server", () => {
  // Solid warns once per process for each server-write category, so all
  // signal-backed hooks are checked together before disposal.
  it("does not write a signal when an atom or ref changes during a render", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const { registry, runRemovals } = makeRegistry()
      const source = Atom.make("before")
      let active = 0
      const derived = Atom.make((get) => {
        active++
        get.addFinalizer(() => {
          active--
        })
        return get(source)
      })
      const writable = Atom.make("before")
      const ref = AtomRef.make("before")

      let derivedValue!: Accessor<string>
      let writableValue!: Accessor<string>
      let setWritable!: (value: string) => void
      let refValue!: Accessor<string>

      const dispose = createRoot((dispose) => {
        provideRegistry(registry, () => {
          derivedValue = useAtomValue(() => derived)
          ;[writableValue, setWritable] = useAtom(() => writable)
          refValue = useAtomRef(() => ref)
          return null
        })
        return dispose
      })

      assert.strictEqual(derivedValue(), "before")
      assert.strictEqual(writableValue(), "before")
      assert.strictEqual(refValue(), "before")

      runRemovals()
      assert.strictEqual(active, 1)

      registry.set(source, "after")
      setWritable("after")
      ref.set("after")

      runRemovals()
      assert.strictEqual(active, 1)
      assert.strictEqual(registry.get(derived), "after")
      assert.strictEqual(registry.get(writable), "after")
      assert.strictEqual(ref.value, "after")

      dispose()
      runRemovals()
      assert.strictEqual(active, 0)

      assert.deepStrictEqual(warn.mock.calls, [])
    } finally {
      warn.mockRestore()
    }
  })
})
