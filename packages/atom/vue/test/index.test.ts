import { useAtomRef } from "@effect/atom-vue"
import { describe, it } from "@effect/vitest"
import * as AtomRef from "effect/reactivity/AtomRef"
import { Assert } from "effect/testing"
import { effectScope, nextTick, shallowRef } from "vue"

describe("atom-vue", () => {
  describe("useAtomRef", () => {
    it("publishes the current value when the selected ref changes", async () => {
      const first = AtomRef.make(1)
      const second = AtomRef.make(10)
      const selected = shallowRef(first)
      const scope = effectScope()
      try {
        const value = scope.run(() => useAtomRef(() => selected.value))!

        selected.value = second
        await nextTick()
        Assert.strictEquals(value.value, 10)
      } finally {
        scope.stop()
      }
    })
  })
})
