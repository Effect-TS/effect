import { describe, it } from "@effect/vitest"
import * as StackTrace from "effect/internal/stackTrace"
import { strictEqual } from "./utils/assert.ts"

const getLimit = (): number | undefined => (Error as { stackTraceLimit?: number | undefined }).stackTraceLimit

describe("stackTraceLimit", () => {
  describe("writable environment", () => {
    it("getStackTraceLimit reflects the current value", () => {
      const prev = getLimit()
      StackTrace.setStackTraceLimit(5)
      strictEqual(StackTrace.getStackTraceLimit(), 5)
      StackTrace.setStackTraceLimit(prev)
    })

    it("setStackTraceLimit updates and restores the limit", () => {
      const prev = StackTrace.getStackTraceLimit()
      StackTrace.setStackTraceLimit(7)
      strictEqual(getLimit(), 7)
      StackTrace.setStackTraceLimit(prev)
      strictEqual(getLimit(), prev)
    })
  })

  it("tolerates a host that denies access to the limit", () => {
    const original = Object.getOwnPropertyDescriptor(Error, "stackTraceLimit")
    Object.defineProperty(Error, "stackTraceLimit", {
      configurable: true,
      get() {
        throw new Error("blocked read")
      },
      set() {
        throw new Error("blocked write")
      }
    })
    try {
      StackTrace.setStackTraceLimit(2)
      strictEqual(StackTrace.getStackTraceLimit(), 0)
    } finally {
      if (original) Object.defineProperty(Error, "stackTraceLimit", original)
      else Reflect.deleteProperty(Error, "stackTraceLimit")
    }
  })

  it("tolerates a limit frozen after module initialization", () => {
    const original = Object.getOwnPropertyDescriptor(Error, "stackTraceLimit")
    Object.defineProperty(Error, "stackTraceLimit", { value: 10, writable: false, configurable: true })
    try {
      StackTrace.setStackTraceLimit(0)
      strictEqual(StackTrace.getStackTraceLimit(), 10)
    } finally {
      if (original) Object.defineProperty(Error, "stackTraceLimit", original)
      else Reflect.deleteProperty(Error, "stackTraceLimit")
    }
  })
})
