import { assert, describe, it } from "@effect/vitest"
import { Effect, References, Schema } from "effect"
import * as StackTrace from "effect/internal/stackTrace"
import { Atom } from "effect/reactivity"
import { vi } from "vitest"

const withCaptureDisabled = <A>(run: () => A): A => {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = 0
  try {
    return run()
  } finally {
    Error.stackTraceLimit = limit
  }
}

// Even an empty stack costs a capture in workerd, so count Error allocations.
const countErrors = (run: () => void): number => {
  const original = globalThis.Error
  let count = 0
  globalThis.Error = new Proxy(original, {
    construct(target, args, newTarget) {
      count++
      return Reflect.construct(target, args, newTarget)
    }
  })
  try {
    run()
    return count
  } finally {
    globalThis.Error = original
  }
}

// Reading `stack` formats every frame, so count reads of it.
const countStackReads = <A>(run: () => A): [A, () => number] => {
  const original = globalThis.Error
  let count = 0
  globalThis.Error = new Proxy(original, {
    construct(target, args, newTarget) {
      return new Proxy(Reflect.construct(target, args, newTarget), {
        get(target, key) {
          if (key === "stack") {
            count++
          }
          return Reflect.get(target, key)
        }
      })
    }
  })
  try {
    return [run(), () => count]
  } finally {
    globalThis.Error = original
  }
}

describe("stack capture", { concurrent: false }, () => {
  it("retains the caller when captureStackTrace is unavailable", () => {
    const original = Object.getOwnPropertyDescriptor(Error, "captureStackTrace")
    if (original && !original.configurable) return
    function boundary() {
      return StackTrace.capture(boundary)
    }
    try {
      Reflect.deleteProperty(Error, "captureStackTrace")
      assert.include(StackTrace.frames(boundary()), "StackCapture.test.ts")
    } finally {
      if (original) Object.defineProperty(Error, "captureStackTrace", original)
    }
  })

  it("reads a tracing frame once and leaves the original line intact for labels", () => {
    let reads = 0
    const site = {
      get stack() {
        reads++
        return "Error\n    at wrapper\n    at caller"
      }
    }
    const frame = StackTrace.lazyFrame(site, 2)
    assert.strictEqual(reads, 0)
    assert.strictEqual(frame(), "at caller")
    assert.strictEqual(frame(), "at caller")
    assert.strictEqual(reads, 1)
    assert.strictEqual(StackTrace.stackLine(site, 2), "    at caller")
  })

  it("selects the same caller with or without a native stack header", () => {
    for (
      const stack of [
        "Error\nwrapper@bundle.js:1:1\ncaller@bundle.js:2:1\nparent@bundle.js:3:1",
        "Error: \nwrapper@bundle.js:1:1\ncaller@bundle.js:2:1\nparent@bundle.js:3:1",
        "wrapper@bundle.js:1:1\ncaller@bundle.js:2:1\nparent@bundle.js:3:1"
      ]
    ) {
      assert.strictEqual(StackTrace.lazyFrame({ stack }, 2)(), "caller@bundle.js:2:1")
      assert.strictEqual(StackTrace.stackLine({ stack }, 1), "wrapper@bundle.js:1:1")
      assert.isUndefined(StackTrace.stackLine({ stack }, 4))
    }
  })

  it("ignores unavailable frames when the stack formatter throws", () => {
    let reads = 0
    const site = {
      get stack(): string {
        reads++
        throw new Error("formatter failed")
      }
    }
    const frame = StackTrace.lazyFrame(site, 1)
    assert.isUndefined(frame())
    assert.isUndefined(frame())
    assert.strictEqual(reads, 1)
    assert.strictEqual(StackTrace.frames(site), "")
  })

  it("restores the limit when capturing an Effect.fn definition throws", () => {
    const original = globalThis.Error
    const limit = original.stackTraceLimit
    const failure = new Error("capture failed")
    let caught: unknown
    try {
      globalThis.Error = new Proxy(original, {
        construct() {
          throw failure
        }
      })
      Effect.fn("test")
    } catch (error) {
      caught = error
    } finally {
      globalThis.Error = original
    }
    assert.strictEqual(caught, failure)
    assert.strictEqual(Error.stackTraceLimit, limit)
  })

  it("module loading bounds probes and restores the stack trace limit", async () => {
    const original = globalThis.Error
    const previous = original.stackTraceLimit
    const limits: Array<number> = []
    vi.resetModules()
    original.stackTraceLimit = 10
    globalThis.Error = new Proxy(original, {
      construct(target, args, newTarget) {
        limits.push(target.stackTraceLimit)
        return Reflect.construct(target, args, newTarget)
      }
    })
    try {
      await import("effect/Utils")
      assert.deepStrictEqual(limits.splice(0), [2])
      assert.strictEqual(original.stackTraceLimit, 10)
      await import("effect/internal/effect")
      assert.deepStrictEqual(limits, [1])
      assert.strictEqual(original.stackTraceLimit, 10)
    } finally {
      globalThis.Error = original
      original.stackTraceLimit = previous
      vi.resetModules()
    }
  })

  it("module loading skips stack formatting at limit zero", async () => {
    const original = globalThis.Error
    const limit = original.stackTraceLimit
    let stackReads = 0
    vi.resetModules()
    original.stackTraceLimit = 0
    globalThis.Error = new Proxy(original, {
      construct(target, args, newTarget) {
        return new Proxy(Reflect.construct(target, args, newTarget), {
          get(target, key, receiver) {
            if (key === "stack") {
              stackReads++
            }
            return Reflect.get(target, key, receiver)
          }
        })
      }
    })
    try {
      // A dynamic import after clearing the cache exercises the load-time probe.
      await import("effect/internal/effect")
    } finally {
      globalThis.Error = original
      original.stackTraceLimit = limit
      vi.resetModules()
    }
    assert.strictEqual(stackReads, 0)
  })

  it("Effect.fn skips definition capture at limit zero", () => {
    const count = withCaptureDisabled(() => countErrors(() => Effect.fn("test")(() => Effect.void)))
    assert.strictEqual(count, 0)
  })

  it("Effect.fn skips invocation capture at limit zero", () => {
    const fn = Effect.fn("test")(() => Effect.void)
    const count = withCaptureDisabled(() => countErrors(() => Effect.runSync(fn())))
    assert.strictEqual(count, 0)
  })

  it("default spans skip capture at limit zero", () => {
    const count = withCaptureDisabled(() => countErrors(() => Effect.runSync(Effect.withSpan(Effect.void, "test"))))
    assert.strictEqual(count, 0)
  })

  it("explicit span capture works at limit zero", () => {
    const frame = withCaptureDisabled(() => {
      const frame = Effect.runSync(Effect.withSpan(References.CurrentStackFrame, "test", { captureStackTrace: true }))
      assert.strictEqual(Error.stackTraceLimit, 0)
      return frame
    })
    assert.match(frame!.stack()!, /StackCapture\.test\.ts:\d+:\d+/)
  })

  it("data-last withSpan honors captureStackTrace options", () => {
    const run = (
      make: () => (self: typeof References.CurrentStackFrame) => Effect.Effect<References.StackFrame | undefined>
    ) => {
      let frame: References.StackFrame | undefined
      const errors = countErrors(() => {
        frame = Effect.runSync(make()(References.CurrentStackFrame))
      })
      return { frame, errors }
    }

    assert.strictEqual(run(() => Effect.withSpan("default")).errors, 1)

    for (
      const make of [
        () => Effect.withSpan("disabled", { captureStackTrace: false }),
        () => Effect.withSpan("override", { captureStackTrace: true }, { captureStackTrace: false })
      ]
    ) {
      const { errors, frame } = run(make)
      assert.strictEqual(errors, 0)
      assert.isUndefined(frame?.stack())
    }

    let attributeReads = 0
    const wrap = Effect.withSpan("lazy", {
      get attributes() {
        attributeReads++
        return { key: "value" }
      }
    })
    assert.strictEqual(attributeReads, 0)
    const frame = Effect.runSync(References.CurrentStackFrame.pipe(wrap))
    assert.isTrue(attributeReads > 0)
    assert.match(frame!.stack()!, /StackCapture\.test\.ts:\d+:\d+/)
  })

  it("atom labels format the location once, on first read", () => {
    const [[labeled, serializable], stackReads] = countStackReads(() =>
      [
        Atom.make(0).pipe(Atom.withLabel("counter")),
        Atom.make(0).pipe(Atom.serializable({ key: "count", schema: Schema.Number }))
      ] as const
    )
    assert.deepStrictEqual([labeled.label![0], serializable.label![0], stackReads()], ["counter", "count", 0])
    const location = labeled.label![1]
    assert.strictEqual(stackReads(), 1)
    const serializableLocation = serializable.label![1]
    assert.strictEqual(stackReads(), 2)
    assert.deepStrictEqual([labeled.label![1], serializable.label![1]], [location, serializableLocation])
    assert.strictEqual(stackReads(), 2)
  })

  it("atom labels skip capture at limit zero", () => {
    const labels: Array<readonly [string, string]> = []
    const count = withCaptureDisabled(() =>
      countErrors(() => {
        labels.push(
          Atom.make(0).pipe(Atom.withLabel("counter")).label!,
          Atom.make(0).pipe(Atom.serializable({ key: "count", schema: Schema.Number })).label!
        )
      })
    )
    assert.strictEqual(count, 0)
    assert.deepStrictEqual(labels, [["counter", ""], ["count", ""]])
  })

  it("continuations mark stack frames directly without internalCall", () => {
    const capture = () => new Error().stack ?? ""
    const handlers = { onSuccess: capture, onFailure: capture }
    const success = /~effect\/Effect\/successCont/
    const failure = /~effect\/Effect\/failureCont/
    for (
      const [effect, marker] of [
        [Effect.map(Effect.succeed(1), capture), success],
        [Effect.match(Effect.succeed(1), handlers), success],
        [Effect.match(Effect.fail("error"), handlers), failure],
        [Effect.matchCause(Effect.fail("error"), handlers), failure]
      ] as const
    ) {
      const stack = Effect.runSync(effect)
      assert.match(stack, marker)
      assert.notMatch(stack, /~effect\/Utils\/internal/)
    }
  })

  it("continuations fall back to internalCall when the load-time stack format is unrecognized", async () => {
    const original = globalThis.Error
    vi.resetModules()
    globalThis.Error = new Proxy(original, {
      construct(target, args, newTarget) {
        const error = Reflect.construct(target, args, newTarget)
        error.stack = "Error\n    at unknown"
        return error
      }
    })
    let EffectMod: typeof Effect
    try {
      EffectMod = await import("effect/Effect")
    } finally {
      globalThis.Error = original
      vi.resetModules()
    }
    const stack = EffectMod.runSync(EffectMod.map(EffectMod.succeed(1), () => new Error().stack ?? ""))
    assert.match(stack, /~effect\/Utils\/internal/)
  })
})
