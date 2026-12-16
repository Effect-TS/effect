import { describe, it, vi } from "@effect/vitest"
import * as StackTraceLimit from "effect/internal/stackTraceLimit"
import { Assert } from "effect/testing"
import { execFileSync } from "node:child_process"

const getLimit = (): number | undefined => (Error as { stackTraceLimit?: number | undefined }).stackTraceLimit

describe("stackTraceLimit", () => {
  describe("writable environment", () => {
    it.skipIf(process.versions.bun !== undefined || process.versions.deno !== undefined)(
      "restores the limit when Effect.fn overflows during stack capture",
      () => {
        // Run outside Vitest so the module transform does not add frames around native capture.
        execFileSync(process.execPath, [
          "--stack-size=256",
          "--input-type=module",
          "--eval",
          `
            import { strictEqual, throws } from "node:assert"
            import { fn } from "effect/Effect"

            function overflow() {
              fn("overflow")
              return 1 + overflow()
            }

            Error.stackTraceLimit = 10
            // Vary the space left for the final capture so overflow can land inside new Error().
            for (let i = 0; i < 24; i++) {
              throws(() => Reflect.apply(overflow, undefined, new Array(i)), RangeError)
              strictEqual(Error.stackTraceLimit, 10)
            }
          `
        ], { cwd: import.meta.dirname })
      }
    )

    it("isStackTraceLimitWritable returns true", () => {
      Assert.isTrue(StackTraceLimit.isStackTraceLimitWritable())
    })

    it("getStackTraceLimit reflects the current value", () => {
      const prev = getLimit()
      StackTraceLimit.setStackTraceLimit(5)
      Assert.strictEquals(StackTraceLimit.getStackTraceLimit(), 5)
      StackTraceLimit.setStackTraceLimit(prev)
    })

    it("setStackTraceLimit updates and restores the limit", () => {
      const prev = StackTraceLimit.getStackTraceLimit()
      StackTraceLimit.setStackTraceLimit(7)
      Assert.strictEquals(getLimit(), 7)
      StackTraceLimit.setStackTraceLimit(prev)
      Assert.strictEquals(getLimit(), prev)
    })
  })

  describe("frozen intrinsics (non-writable Error.stackTraceLimit)", () => {
    // The writability check is cached at module load, so re-import the module
    // after redefining the property to exercise the frozen path.
    it("degrades to a no-op without throwing", async () => {
      const original = Object.getOwnPropertyDescriptor(Error, "stackTraceLimit")
      Object.defineProperty(Error, "stackTraceLimit", {
        value: 10,
        writable: false,
        configurable: true,
        enumerable: original?.enumerable ?? false
      })
      try {
        vi.resetModules()
        const frozen = await import("effect/internal/stackTraceLimit")

        Assert.isFalse(frozen.isStackTraceLimitWritable())

        // reading still works
        Assert.strictEquals(frozen.getStackTraceLimit(), 10)

        // setStackTraceLimit is a silent no-op rather than throwing
        frozen.setStackTraceLimit(0)
        Assert.strictEquals(getLimit(), 10)
      } finally {
        if (original !== undefined) {
          Object.defineProperty(Error, "stackTraceLimit", original)
        }
        vi.resetModules()
      }
    })
  })
})
