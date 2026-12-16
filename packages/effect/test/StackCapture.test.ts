import { describe, it } from "@effect/vitest"
import { Effect, References, Schema } from "effect"
import { frames, makeStackCleaner, stackLine } from "effect/internal/tracer"
import { Atom } from "effect/reactivity"
import { Assert } from "effect/testing"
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
  it("selects the same tracing and label frames with or without an error header", () => {
    for (const header of ["Error\n", "Error: \n", "Error\r\n", ""]) {
      const trace = "wrapper@bundle.js:1:1\n  caller@bundle.js:2:1\nparent@bundle.js:3:1"
      const stack = header + trace
      Assert.strictEquals(frames({ stack }), "\n" + trace)
      Assert.strictEquals(makeStackCleaner(2)(() => stack)(), "caller@bundle.js:2:1")
      Assert.strictEquals(stackLine(stack, 2), "  caller@bundle.js:2:1")
      Assert.isUndefined(stackLine(stack, 4))
    }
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
      Assert.equals(limits.splice(0), [2])
      Assert.strictEquals(original.stackTraceLimit, 10)
      await import("effect/internal/effect")
      Assert.equals(limits, [1])
      Assert.strictEquals(original.stackTraceLimit, 10)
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
    Assert.strictEquals(stackReads, 0)
  })

  it("Effect.fn skips definition capture at limit zero", () => {
    const count = withCaptureDisabled(() => countErrors(() => Effect.fn("test")(() => Effect.void)))
    Assert.strictEquals(count, 0)
  })

  it("Effect.fn skips invocation capture at limit zero", () => {
    const fn = Effect.fn("test")(() => Effect.void)
    const count = withCaptureDisabled(() => countErrors(() => Effect.runSync(fn())))
    Assert.strictEquals(count, 0)
  })

  it("default spans skip capture at limit zero", () => {
    const count = withCaptureDisabled(() => countErrors(() => Effect.runSync(Effect.withSpan(Effect.void, "test"))))
    Assert.strictEquals(count, 0)
  })

  it("explicit span capture works at limit zero", () => {
    const frame = withCaptureDisabled(() => {
      const frame = Effect.runSync(Effect.withSpan(References.CurrentStackFrame, "test", { captureStackTrace: true }))
      Assert.strictEquals(Error.stackTraceLimit, 0)
      return frame
    })
    Assert.match(frame!.stack()!, /StackCapture\.test\.ts:\d+:\d+/)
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

    Assert.strictEquals(run(() => Effect.withSpan("default")).errors, 1)

    for (
      const make of [
        () => Effect.withSpan("disabled", { captureStackTrace: false }),
        () => Effect.withSpan("override", { captureStackTrace: true }, { captureStackTrace: false })
      ]
    ) {
      const { errors, frame } = run(make)
      Assert.strictEquals(errors, 0)
      Assert.isUndefined(frame?.stack())
    }

    let attributeReads = 0
    const wrap = Effect.withSpan("lazy", {
      get attributes() {
        attributeReads++
        return { key: "value" }
      }
    })
    Assert.strictEquals(attributeReads, 0)
    const frame = Effect.runSync(References.CurrentStackFrame.pipe(wrap))
    Assert.isTrue(attributeReads > 0)
    Assert.match(frame!.stack()!, /StackCapture\.test\.ts:\d+:\d+/)
  })

  it("atom labels format the location once, on first read", () => {
    const [[labeled, serializable], stackReads] = countStackReads(() =>
      [
        Atom.make(0).pipe(Atom.withLabel("counter")),
        Atom.make(0).pipe(Atom.serializable({ key: "count", schema: Schema.Number }))
      ] as const
    )
    Assert.equals([labeled.label![0], serializable.label![0], stackReads()], ["counter", "count", 0])
    const location = labeled.label![1]
    Assert.strictEquals(stackReads(), 1)
    const serializableLocation = serializable.label![1]
    Assert.strictEquals(stackReads(), 2)
    Assert.equals([labeled.label![1], serializable.label![1]], [location, serializableLocation])
    Assert.strictEquals(stackReads(), 2)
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
    Assert.strictEquals(count, 0)
    Assert.equals(labels, [["counter", ""], ["count", ""]])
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
      Assert.match(stack, marker)
      Assert.notMatch(stack, /~effect\/Utils\/internal/)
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
    Assert.match(stack, /~effect\/Utils\/internal/)
  })
})
