import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Exit from "effect/Exit"
import { pipe } from "effect/Function"
import * as Hash from "effect/Hash"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { Assert } from "effect/testing"
import { inspect } from "node:util"
import { describe, it } from "vitest"

describe("Cause", () => {
  it("uses reasons in runtime JSON and Node inspection", () => {
    const cause = Cause.combine(Cause.fail("boom"), Cause.die("bad"))
    const json = {
      _id: "Cause",
      reasons: [{ _tag: "Fail", error: "boom" }, { _tag: "Die", defect: "bad" }]
    }
    Assert.equals(cause.toJSON(), json)
    Assert.strictEquals(JSON.stringify(cause), JSON.stringify(json))
    Assert.strictEquals(inspect(cause), inspect(json))
  })

  describe("TypeId", () => {
    it("is a string constant", () => {
      Assert.strictEquals(Cause.TypeId, "~effect/Cause")
    })
  })

  describe("ReasonTypeId", () => {
    it("is a string constant", () => {
      Assert.strictEquals(Cause.ReasonTypeId, "~effect/Cause/Reason")
    })
  })

  describe("isCause", () => {
    it("returns true for Cause values", () => {
      Assert.isTrue(Cause.isCause(Cause.empty))
      Assert.isTrue(Cause.isCause(Cause.fail("error")))
      Assert.isTrue(Cause.isCause(Cause.die("defect")))
      Assert.isTrue(Cause.isCause(Cause.interrupt(1)))
    })

    it("returns false for non-Cause values", () => {
      Assert.isFalse(Cause.isCause(null))
      Assert.isFalse(Cause.isCause(undefined))
      Assert.isFalse(Cause.isCause("string"))
      Assert.isFalse(Cause.isCause(42))
      Assert.isFalse(Cause.isCause({}))
      Assert.isFalse(Cause.isCause([]))
    })
  })

  describe("isReason", () => {
    it("returns true for Reason values", () => {
      Assert.isTrue(Cause.isReason(Cause.makeFailReason("error")))
      Assert.isTrue(Cause.isReason(Cause.makeDieReason("defect")))
      Assert.isTrue(Cause.isReason(Cause.makeInterruptReason(1)))
    })

    it("returns true for reasons extracted from a cause", () => {
      const reason = Cause.fail("error").reasons[0]
      Assert.isTrue(Cause.isReason(reason))
    })

    it("returns false for non-Reason values", () => {
      Assert.isFalse(Cause.isReason(null))
      Assert.isFalse(Cause.isReason("string"))
      Assert.isFalse(Cause.isReason(Cause.fail("error")))
    })
  })

  describe("isFailReason", () => {
    it("narrows Fail reasons", () => {
      const reason = Cause.fail("error").reasons[0]
      Assert.isTrue(Cause.isFailReason(reason))
    })

    it("rejects Die and Interrupt reasons", () => {
      const die = Cause.die("defect").reasons[0]
      const interrupt = Cause.interrupt(1).reasons[0]
      Assert.isFalse(Cause.isFailReason(die))
      Assert.isFalse(Cause.isFailReason(interrupt))
    })
  })

  describe("isDieReason", () => {
    it("narrows Die reasons", () => {
      const reason = Cause.die("defect").reasons[0]
      Assert.isTrue(Cause.isDieReason(reason))
    })

    it("rejects Fail and Interrupt reasons", () => {
      const fail = Cause.fail("error").reasons[0]
      const interrupt = Cause.interrupt(1).reasons[0]
      Assert.isFalse(Cause.isDieReason(fail))
      Assert.isFalse(Cause.isDieReason(interrupt))
    })
  })

  describe("isInterruptReason", () => {
    it("narrows Interrupt reasons", () => {
      const reason = Cause.interrupt(1).reasons[0]
      Assert.isTrue(Cause.isInterruptReason(reason))
    })

    it("rejects Fail and Die reasons", () => {
      const fail = Cause.fail("error").reasons[0]
      const die = Cause.die("defect").reasons[0]
      Assert.isFalse(Cause.isInterruptReason(fail))
      Assert.isFalse(Cause.isInterruptReason(die))
    })
  })

  describe("empty", () => {
    it("has no reasons", () => {
      Assert.strictEquals(Cause.empty.reasons.length, 0)
    })

    it("is a Cause", () => {
      Assert.isTrue(Cause.isCause(Cause.empty))
    })
  })

  describe("fail", () => {
    it("creates a cause with a single Fail reason", () => {
      const cause = Cause.fail("error")
      Assert.strictEquals(cause.reasons.length, 1)
      Assert.isTrue(Cause.isFailReason(cause.reasons[0]))
    })

    it("preserves the error value", () => {
      const cause = Cause.fail("error")
      const reason = cause.reasons[0]
      if (Cause.isFailReason(reason)) {
        Assert.strictEquals(reason.error, "error")
      }
    })

    it("works with various error types", () => {
      const obj = { key: "value" }
      const cause = Cause.fail(obj)
      const reason = cause.reasons[0]
      if (Cause.isFailReason(reason)) {
        Assert.strictEquals(reason.error, obj)
      }
    })
  })

  describe("die", () => {
    it("creates a cause with a single Die reason", () => {
      const cause = Cause.die("defect")
      Assert.strictEquals(cause.reasons.length, 1)
      Assert.isTrue(Cause.isDieReason(cause.reasons[0]))
    })

    it("preserves the defect value", () => {
      const cause = Cause.die("defect")
      const reason = cause.reasons[0]
      if (Cause.isDieReason(reason)) {
        Assert.strictEquals(reason.defect, "defect")
      }
    })

    it("works with Error instances", () => {
      const err = new Error("boom")
      const cause = Cause.die(err)
      const reason = cause.reasons[0]
      if (Cause.isDieReason(reason)) {
        Assert.strictEquals(reason.defect, err)
      }
    })
  })

  describe("interrupt", () => {
    it("creates a cause with a single Interrupt reason", () => {
      const cause = Cause.interrupt(123)
      Assert.strictEquals(cause.reasons.length, 1)
      Assert.isTrue(Cause.isInterruptReason(cause.reasons[0]))
    })

    it("preserves the fiber ID", () => {
      const cause = Cause.interrupt(42)
      const reason = cause.reasons[0]
      if (Cause.isInterruptReason(reason)) {
        Assert.strictEquals(reason.fiberId, 42)
      }
    })

    it("allows undefined fiber ID", () => {
      const cause = Cause.interrupt()
      const reason = cause.reasons[0]
      if (Cause.isInterruptReason(reason)) {
        Assert.strictEquals(reason.fiberId, undefined)
      }
    })
  })

  describe("fromReasons", () => {
    it("creates a cause from an array of reasons", () => {
      const reasons = [
        Cause.makeFailReason("err1"),
        Cause.makeFailReason("err2")
      ]
      const cause = Cause.fromReasons(reasons)
      Assert.strictEquals(cause.reasons.length, 2)
    })

    it("creates empty cause from empty array", () => {
      const cause = Cause.fromReasons([])
      Assert.strictEquals(cause.reasons.length, 0)
    })

    it("supports mixed reason types", () => {
      const reasons = [
        Cause.makeFailReason("error"),
        Cause.makeDieReason("defect"),
        Cause.makeInterruptReason(1)
      ]
      const cause = Cause.fromReasons(reasons)
      Assert.strictEquals(cause.reasons.length, 3)
    })
  })

  describe("makeFailReason", () => {
    it("creates a Fail reason with _tag and error", () => {
      const reason = Cause.makeFailReason("error")
      Assert.strictEquals(reason._tag, "Fail")
      Assert.strictEquals(reason.error, "error")
    })
  })

  describe("makeDieReason", () => {
    it("creates a Die reason with _tag and defect", () => {
      const reason = Cause.makeDieReason("defect")
      Assert.strictEquals(reason._tag, "Die")
      Assert.strictEquals(reason.defect, "defect")
    })
  })

  describe("makeInterruptReason", () => {
    it("creates an Interrupt reason with _tag and fiberId", () => {
      const reason = Cause.makeInterruptReason(42)
      Assert.strictEquals(reason._tag, "Interrupt")
      Assert.strictEquals(reason.fiberId, 42)
    })

    it("allows undefined fiberId", () => {
      const reason = Cause.makeInterruptReason()
      Assert.strictEquals(reason._tag, "Interrupt")
      Assert.strictEquals(reason.fiberId, undefined)
    })
  })

  describe("hasFails", () => {
    it("returns true when cause has Fail reasons", () => {
      Assert.isTrue(Cause.hasFails(Cause.fail("error")))
    })

    it("returns false when cause has no Fail reasons", () => {
      Assert.isFalse(Cause.hasFails(Cause.die("defect")))
      Assert.isFalse(Cause.hasFails(Cause.interrupt(1)))
      Assert.isFalse(Cause.hasFails(Cause.empty))
    })

    it("returns true for combined cause with at least one Fail", () => {
      const combined = Cause.combine(Cause.die("defect"), Cause.fail("error"))
      Assert.isTrue(Cause.hasFails(combined))
    })
  })

  describe("hasDies", () => {
    it("returns true when cause has Die reasons", () => {
      Assert.isTrue(Cause.hasDies(Cause.die("defect")))
    })

    it("returns false when cause has no Die reasons", () => {
      Assert.isFalse(Cause.hasDies(Cause.fail("error")))
      Assert.isFalse(Cause.hasDies(Cause.interrupt(1)))
      Assert.isFalse(Cause.hasDies(Cause.empty))
    })
  })

  describe("hasInterrupts", () => {
    it("returns true when cause has Interrupt reasons", () => {
      Assert.isTrue(Cause.hasInterrupts(Cause.interrupt(1)))
    })

    it("returns false when cause has no Interrupt reasons", () => {
      Assert.isFalse(Cause.hasInterrupts(Cause.fail("error")))
      Assert.isFalse(Cause.hasInterrupts(Cause.die("defect")))
      Assert.isFalse(Cause.hasInterrupts(Cause.empty))
    })
  })

  describe("hasInterruptsOnly", () => {
    it("returns true when all reasons are Interrupts", () => {
      Assert.isTrue(Cause.hasInterruptsOnly(Cause.interrupt(1)))
      const combined = Cause.combine(Cause.interrupt(1), Cause.interrupt(2))
      Assert.isTrue(Cause.hasInterruptsOnly(combined))
    })

    it("returns false for empty cause", () => {
      Assert.isFalse(Cause.hasInterruptsOnly(Cause.empty))
    })

    it("returns false when mixed with other reason types", () => {
      const combined = Cause.combine(Cause.interrupt(1), Cause.fail("error"))
      Assert.isFalse(Cause.hasInterruptsOnly(combined))
    })
  })

  describe("squash", () => {
    it("returns the first Fail even after an interrupt and a defect", () => {
      const cause = Cause.fromReasons([
        Cause.makeInterruptReason(1),
        Cause.makeDieReason("defect"),
        Cause.makeFailReason("first"),
        Cause.makeFailReason("second")
      ])
      Assert.strictEquals(Cause.squash(cause), "first")
    })

    it("returns the first Die when there are no Fails", () => {
      const cause = Cause.fromReasons([
        Cause.makeInterruptReason(1),
        Cause.makeDieReason("first"),
        Cause.makeDieReason("second")
      ])
      Assert.strictEquals(Cause.squash(cause), "first")
    })

    it("reports an interrupt-only cause", () => {
      const result = Cause.squash(Cause.interrupt(1))
      Assert.ok(result instanceof Error)
      Assert.strictEquals(result.message, "All fibers interrupted without error")
    })

    it("reports an empty cause", () => {
      const result = Cause.squash(Cause.empty)
      Assert.ok(result instanceof Error)
      Assert.strictEquals(result.message, "Empty cause")
    })
  })

  describe("findFail", () => {
    it("returns success with the first Fail reason", () => {
      const result = Cause.findFail(Cause.fail("error"))
      Assert.isTrue(Result.isSuccess(result))
      if (Result.isSuccess(result)) {
        Assert.strictEquals(result.success.error, "error")
        Assert.strictEquals(result.success._tag, "Fail")
      }
    })

    it("returns failure when no Fail reason exists", () => {
      const result = Cause.findFail(Cause.die("defect"))
      Assert.isTrue(Result.isFailure(result))
    })

    it("returns failure for empty cause", () => {
      const result = Cause.findFail(Cause.empty)
      Assert.isTrue(Result.isFailure(result))
    })
  })

  describe("findError", () => {
    it("returns success with the error value", () => {
      const result = Cause.findError(Cause.fail("error"))
      Assert.isTrue(Result.isSuccess(result))
      if (Result.isSuccess(result)) {
        Assert.strictEquals(result.success, "error")
      }
    })

    it("returns failure when no Fail reason exists", () => {
      const result = Cause.findError(Cause.die("defect"))
      Assert.isTrue(Result.isFailure(result))
    })
  })

  describe("findErrorOption", () => {
    it("returns Some with the error value", () => {
      const result = Cause.findErrorOption(Cause.fail("error"))
      Assert.isTrue(Option.isSome(result))
      if (Option.isSome(result)) {
        Assert.strictEquals(result.value, "error")
      }
    })

    it("returns None when no Fail reason exists", () => {
      Assert.isTrue(Option.isNone(Cause.findErrorOption(Cause.die("defect"))))
      Assert.isTrue(Option.isNone(Cause.findErrorOption(Cause.empty)))
    })
  })

  describe("findDie", () => {
    it("returns success with the first Die reason", () => {
      const result = Cause.findDie(Cause.die("defect"))
      Assert.isTrue(Result.isSuccess(result))
      if (Result.isSuccess(result)) {
        Assert.strictEquals(result.success.defect, "defect")
        Assert.strictEquals(result.success._tag, "Die")
      }
    })

    it("returns failure when no Die reason exists", () => {
      const result = Cause.findDie(Cause.fail("error"))
      Assert.isTrue(Result.isFailure(result))
    })
  })

  describe("findDefect", () => {
    it("returns success with the defect value", () => {
      const result = Cause.findDefect(Cause.die("defect"))
      Assert.isTrue(Result.isSuccess(result))
      if (Result.isSuccess(result)) {
        Assert.strictEquals(result.success, "defect")
      }
    })

    it("returns failure when no Die reason exists", () => {
      const result = Cause.findDefect(Cause.fail("error"))
      Assert.isTrue(Result.isFailure(result))
    })
  })

  describe("findInterrupt", () => {
    it("returns success with the first Interrupt reason", () => {
      const result = Cause.findInterrupt(Cause.interrupt(42))
      Assert.isTrue(Result.isSuccess(result))
      if (Result.isSuccess(result)) {
        Assert.strictEquals(result.success.fiberId, 42)
        Assert.strictEquals(result.success._tag, "Interrupt")
      }
    })

    it("returns failure when no Interrupt reason exists", () => {
      const result = Cause.findInterrupt(Cause.fail("error"))
      Assert.isTrue(Result.isFailure(result))
    })
  })

  describe("interruptors", () => {
    it("returns a set of fiber IDs", () => {
      const cause = Cause.combine(Cause.interrupt(1), Cause.interrupt(2))
      const ids = Cause.interruptors(cause)
      Assert.isTrue(ids.has(1))
      Assert.isTrue(ids.has(2))
      Assert.strictEquals(ids.size, 2)
    })

    it("returns empty set for non-interrupt causes", () => {
      Assert.strictEquals(Cause.interruptors(Cause.fail("error")).size, 0)
      Assert.strictEquals(Cause.interruptors(Cause.empty).size, 0)
    })

    it("excludes undefined fiber IDs from set", () => {
      const cause = Cause.interrupt()
      const ids = Cause.interruptors(cause)
      Assert.isFalse(ids.has(undefined as any))
    })
  })

  describe("filterInterruptors", () => {
    it("returns success with fiber ID set when interrupts exist", () => {
      const result = Cause.filterInterruptors(Cause.interrupt(1))
      Assert.isTrue(Result.isSuccess(result))
      if (Result.isSuccess(result)) {
        Assert.isTrue(result.success.has(1))
      }
    })

    it("returns failure when no interrupts exist", () => {
      const result = Cause.filterInterruptors(Cause.fail("error"))
      Assert.isTrue(Result.isFailure(result))
    })
  })

  describe("map", () => {
    it("transforms error values in Fail reasons (data-first)", () => {
      const cause = Cause.fail("error")
      const mapped = Cause.map(cause, (e) => e.toUpperCase())
      const reason = mapped.reasons[0]
      if (Cause.isFailReason(reason)) {
        Assert.strictEquals(reason.error, "ERROR")
      }
    })

    it("works in data-last (pipeable) form", () => {
      const mapped = pipe(Cause.fail(1), Cause.map((n) => n + 1))
      const reason = mapped.reasons[0]
      if (Cause.isFailReason(reason)) {
        Assert.strictEquals(reason.error, 2)
      }
    })

    it("does not affect Die reasons", () => {
      const cause = Cause.die("defect")
      const mapped = Cause.map(cause, () => "should not appear")
      Assert.strictEquals(mapped.reasons.length, 1)
      Assert.isTrue(Cause.isDieReason(mapped.reasons[0]))
    })

    it("does not affect Interrupt reasons", () => {
      const cause = Cause.interrupt(1)
      const mapped = Cause.map(cause, () => "should not appear")
      Assert.strictEquals(mapped.reasons.length, 1)
      Assert.isTrue(Cause.isInterruptReason(mapped.reasons[0]))
    })

    it("maps empty cause to empty cause", () => {
      const mapped = Cause.map(Cause.empty, () => "x")
      Assert.strictEquals(mapped.reasons.length, 0)
    })
  })

  describe("combine", () => {
    it("preserves unequal reasons with colliding hashes while removing duplicates", () => {
      class Collision implements Equal.Equal {
        constructor(readonly value: string) {}
        [Hash.symbol](): number {
          return 0
        }
        [Equal.symbol](that: Equal.Equal): boolean {
          return that instanceof Collision && this.value === that.value
        }
      }

      const first = Cause.makeFailReason(new Collision("first"))
      const second = Cause.makeFailReason(new Collision("second"))
      const duplicate = Cause.makeFailReason(new Collision("first"))
      Assert.strictEquals(Hash.hash(first), Hash.hash(second))
      Assert.isFalse(Equal.equals(first, second))

      const combined = Cause.combine(
        Cause.fromReasons([first, second, first]),
        Cause.fromReasons([duplicate, second])
      )
      Assert.strictEquals(combined.reasons.length, 2)
      Assert.strictEquals(combined.reasons[0], first)
      Assert.strictEquals(combined.reasons[1], second)
      Assert.strictEquals(Cause.combine(combined, Cause.fromReasons([duplicate])), combined)
      Assert.equals(
        Cause.combine(Cause.fromReasons([first, duplicate]), Cause.fromReasons([second])).reasons,
        [first, second]
      )
    })

    it("merges two causes (data-first)", () => {
      const combined = Cause.combine(Cause.fail("a"), Cause.fail("b"))
      Assert.strictEquals(combined.reasons.length, 2)
    })

    it("works in data-last (pipeable) form", () => {
      const combined = pipe(Cause.fail("a"), Cause.combine(Cause.fail("b")))
      Assert.strictEquals(combined.reasons.length, 2)
    })

    it("combining with empty returns the other cause", () => {
      const cause = Cause.fail("error")
      const combined1 = Cause.combine(cause, Cause.empty)
      const combined2 = Cause.combine(Cause.empty, cause)
      Assert.strictEquals(combined1.reasons.length, 1)
      Assert.strictEquals(combined2.reasons.length, 1)
    })

    it("combines mixed reason types", () => {
      const combined = Cause.combine(
        Cause.fail("error"),
        Cause.combine(Cause.die("defect"), Cause.interrupt(1))
      )
      Assert.strictEquals(combined.reasons.length, 3)
    })
  })

  describe("prettyErrors", () => {
    it("converts Fail with Error to array of Errors", () => {
      const cause = Cause.fail(new Error("boom"))
      const errors = Cause.prettyErrors(cause)
      Assert.strictEquals(errors.length, 1)
      Assert.ok(errors[0] instanceof Error)
      Assert.ok(errors[0].message.includes("boom"))
    })

    it("preserves every frame of a headerless Safari stack", () => {
      const first = "throwsHere@https://example.com/app.js:10:5"
      for (const stack of [first, `${first}\ncaller@https://example.com/app.js:20:3`]) {
        const error = new Error("boom")
        error.stack = stack
        Assert.strictEquals(Cause.prettyErrors(Cause.fail(error))[0].stack, `Error: boom\n${stack}`)
      }
    })

    it("preserves a single-line stack header for a multiline message", () => {
      const error = new Error("boom\n    at Generator.next")
      error.stack = "Error: boom     at Generator.next\n    at caller (app.js:10:5)"
      const [pretty] = Cause.prettyErrors(Cause.die(error))
      Assert.strictEquals(pretty.message, error.message)
      Assert.strictEquals(pretty.stack, error.stack)
    })

    it("strips a V8 header followed by CRLF", () => {
      const error = new Error("boom")
      error.stack = "Error: boom\r\n    at throwsHere (app.js:10:5)"
      Assert.strictEquals(
        Cause.prettyErrors(Cause.fail(error))[0].stack,
        "Error: boom\n    at throwsHere (app.js:10:5)"
      )
    })

    it("strips a name-only V8 header when the message is empty", () => {
      const error = new Error()
      error.stack = "Error\n    at throwsHere (app.js:10:5)"
      const [pretty] = Cause.prettyErrors(Cause.fail(error))
      Assert.strictEquals(pretty.stack, "Error: \n    at throwsHere (app.js:10:5)")
      Assert.strictEquals(Cause.prettyErrors(Cause.fail(pretty))[0].stack, pretty.stack)
    })

    it("converts Fail with string to Error", () => {
      const cause = Cause.fail("string error")
      const errors = Cause.prettyErrors(cause)
      Assert.strictEquals(errors.length, 1)
      Assert.ok(errors[0] instanceof Error)
    })

    it("converts Die to Error", () => {
      const cause = Cause.die("defect")
      const errors = Cause.prettyErrors(cause)
      Assert.strictEquals(errors.length, 1)
      Assert.ok(errors[0] instanceof Error)
    })

    it("returns InterruptError for interrupt-only cause", () => {
      const cause = Cause.interrupt(1)
      const errors = Cause.prettyErrors(cause)
      Assert.strictEquals(errors.length, 1)
      Assert.ok(errors[0] instanceof Error)
    })

    it("handles empty cause", () => {
      const errors = Cause.prettyErrors(Cause.empty)
      Assert.ok(Array.isArray(errors))
    })

    it("preserves falsy Error causes", () => {
      for (const value of [0, false, "", null]) {
        const [error] = Cause.prettyErrors(Cause.fail(new Error("outer", { cause: value })))
        Assert.ok(error.cause instanceof Error)
        Assert.strictEquals(error.cause.message, `Unknown error: ${value}`)
      }
      for (const original of [new Error("outer"), new Error("outer", { cause: undefined })]) {
        const [error] = Cause.prettyErrors(Cause.fail(original))
        Assert.strictEquals(error.cause, undefined)
      }
    })

    it("restores Error.stackTraceLimit when formatting a reason throws", () => {
      const limit = Error.stackTraceLimit
      const error = new Error("boom")
      Object.defineProperty(error, "stack", {
        get() {
          throw new Error("stack getter")
        }
      })
      Assert.match(Assert.throws(() => Cause.prettyErrors(Cause.fail(error)), Error).message, /stack getter/)
      Assert.strictEquals(Error.stackTraceLimit, limit)
    })

    it("stops at a cyclic Error cause", () => {
      const a = new Error("a")
      const b = new Error("b", { cause: a })
      a.cause = b
      const [error] = Cause.prettyErrors(Cause.fail(a))
      Assert.strictEquals(error.message, "a")
      Assert.ok(error.cause instanceof Error)
      Assert.strictEquals(error.cause.message, "b")
      Assert.strictEquals(error.cause.cause, undefined)
    })
  })

  describe("pretty", () => {
    it("renders a Fail cause as a string", () => {
      const cause = Cause.fail("something went wrong")
      const rendered = Cause.pretty(cause)
      Assert.strictEquals(typeof rendered, "string")
      Assert.ok(rendered.includes("something went wrong"))
    })

    it("renders a Die cause as a string", () => {
      const cause = Cause.die(new Error("unexpected"))
      const rendered = Cause.pretty(cause)
      Assert.strictEquals(typeof rendered, "string")
      Assert.ok(rendered.includes("unexpected"))
    })

    it("returns a string for empty cause", () => {
      const rendered = Cause.pretty(Cause.empty)
      Assert.strictEquals(typeof rendered, "string")
    })

    it("cuts the stack of a defect at the internal frame that called user code", async () => {
      const render = async (effect: Effect.Effect<unknown, unknown>): Promise<string> => {
        const exit = await Effect.runPromiseExit(effect)
        Assert.ok(Exit.isFailure(exit))
        return Cause.pretty(exit.cause)
      }
      for (
        const effect of [
          Effect.try({ try: userCode, catch: userCode }),
          // the catcher runs outside the run loop, so it relies on the marker frame
          Effect.tryPromise({ try: () => Promise.reject(1), catch: userCode })
        ]
      ) {
        const rendered = await render(effect)
        Assert.match(rendered, /at userCode /)
        Assert.notMatch(rendered, /~effect\/Utils\/internal/)
      }
    })

    const userCode = (): never => {
      throw new Error("boom")
    }
    const assertCleanStack = (effect: Effect.Effect<unknown, unknown>): void => {
      const exit = Effect.runSyncExit(effect)
      Assert.ok(Exit.isFailure(exit))
      const rendered = Cause.pretty(exit.cause)
      Assert.match(rendered, /\buserCode \(/)
      Assert.notMatch(rendered, /\/src\/internal\/|~effect\/Utils\/internal/)
    }

    it("does not render internal frames from match and matchCause handlers", () => {
      for (const source of [Effect.succeed(1), Effect.fail("error")]) {
        assertCleanStack(Effect.match(source, { onSuccess: userCode, onFailure: userCode }))
        assertCleanStack(Effect.matchCause(source, { onSuccess: userCode, onFailure: userCode }))
      }
    })

    it("does not render internal frames from map", () => {
      assertCleanStack(Effect.map(Effect.succeed(1), userCode))
    })

    // Bun's Suspend tail call drops the frame the cleaner cuts at, so only V8
    // runtimes are covered
    it.skipIf(process.versions.bun !== undefined)("keeps the throw location of defects from sync and suspend", () => {
      assertCleanStack(Effect.sync(userCode))
      assertCleanStack(Effect.suspend(userCode))
    })
  })

  describe("annotate", () => {
    it("attaches annotations to a cause (data-first)", () => {
      const cause = Cause.fail("error")
      const annotated = Cause.annotate(cause, Context.empty())
      Assert.isTrue(Cause.isCause(annotated))
      Assert.strictEquals(annotated.reasons.length, 1)
    })

    it("works in data-last (pipeable) form", () => {
      const annotated = pipe(Cause.fail("error"), Cause.annotate(Context.empty()))
      Assert.isTrue(Cause.isCause(annotated))
    })

    it("does not mutate the original cause", () => {
      const original = Cause.fail("error")
      Cause.annotate(original, Context.empty())
      Assert.strictEquals(original.reasons.length, 1)
    })

    it("hashes a reason's error or defect before its annotations", () => {
      class Key extends Context.Service<Key, object>()("Key") {}
      const order: Array<string> = []
      const value = (name: string) => ({
        [Hash.symbol]() {
          order.push(name)
          return 0
        }
      })
      for (const cause of [Cause.fail(value("payload")), Cause.die(value("payload"))]) {
        order.length = 0
        Hash.hash(Cause.annotate(cause, Context.make(Key, value("annotation"))).reasons[0])
        Assert.equals(order, ["payload", "annotation"])
      }
    })
  })

  describe("reasonAnnotations", () => {
    it("returns annotations from a reason", () => {
      const reason = Cause.makeFailReason("error")
      const anns = Cause.reasonAnnotations(reason)
      Assert.ok(anns !== undefined)
    })
  })

  describe("annotations", () => {
    it("returns merged annotations from a cause", () => {
      const cause = Cause.fail("error")
      const anns = Cause.annotations(cause)
      Assert.ok(anns !== undefined)
    })
  })

  describe("StackTrace", () => {
    it("is a Context.Service", () => {
      Assert.ok(Cause.StackTrace !== undefined)
    })
  })

  describe("InterruptorStackTrace", () => {
    it("is a Context.Service", () => {
      Assert.ok(Cause.InterruptorStackTrace !== undefined)
    })
  })

  describe("NoSuchElementError", () => {
    it("creates an error with _tag and message", () => {
      const error = new Cause.NoSuchElementError("not found")
      Assert.strictEquals(error._tag, "NoSuchElementError")
      Assert.strictEquals(error.message, "not found")
    })

    it("creates an error without message", () => {
      const error = new Cause.NoSuchElementError()
      Assert.strictEquals(error._tag, "NoSuchElementError")
    })

    it("is an instance of Error", () => {
      const error = new Cause.NoSuchElementError()
      Assert.ok(error instanceof Error)
    })
  })

  describe("isNoSuchElementError", () => {
    it("returns true for NoSuchElementError instances", () => {
      Assert.isTrue(Cause.isNoSuchElementError(new Cause.NoSuchElementError()))
    })

    it("returns false for other values", () => {
      Assert.isFalse(Cause.isNoSuchElementError("nope"))
      Assert.isFalse(Cause.isNoSuchElementError(new Error()))
      Assert.isFalse(Cause.isNoSuchElementError(null))
    })
  })

  describe("NoSuchElementErrorTypeId", () => {
    it("is a string constant", () => {
      Assert.strictEquals(Cause.NoSuchElementErrorTypeId, "~effect/Cause/NoSuchElementError")
    })
  })

  describe("Done", () => {
    it("creates a Done signal without value", () => {
      const d = Cause.Done()
      Assert.strictEquals(d._tag, "Done")
      Assert.strictEquals(d.value, undefined)
    })

    it("creates a Done signal with a value", () => {
      const d = Cause.Done(42)
      Assert.strictEquals(d._tag, "Done")
      Assert.strictEquals(d.value, 42)
    })
  })

  describe("isDone", () => {
    it("returns true for Done values", () => {
      Assert.isTrue(Cause.isDone(Cause.Done()))
      Assert.isTrue(Cause.isDone(Cause.Done(42)))
    })

    it("returns false for other values", () => {
      Assert.isFalse(Cause.isDone("not done"))
      Assert.isFalse(Cause.isDone(null))
      Assert.isFalse(Cause.isDone(new Cause.NoSuchElementError()))
    })
  })

  describe("DoneTypeId", () => {
    it("is a string constant", () => {
      Assert.strictEquals(Cause.DoneTypeId, "~effect/Cause/Done")
    })
  })

  describe("TimeoutError", () => {
    it("creates an error with _tag and message", () => {
      const error = new Cause.TimeoutError("timed out")
      Assert.strictEquals(error._tag, "TimeoutError")
      Assert.strictEquals(error.message, "timed out")
    })

    it("creates an error without message", () => {
      const error = new Cause.TimeoutError()
      Assert.strictEquals(error._tag, "TimeoutError")
    })

    it("is an instance of Error", () => {
      Assert.ok(new Cause.TimeoutError() instanceof Error)
    })
  })

  describe("isTimeoutError", () => {
    it("returns true for TimeoutError instances", () => {
      Assert.isTrue(Cause.isTimeoutError(new Cause.TimeoutError()))
    })

    it("returns false for other values", () => {
      Assert.isFalse(Cause.isTimeoutError("nope"))
      Assert.isFalse(Cause.isTimeoutError(new Error()))
    })
  })

  describe("TimeoutErrorTypeId", () => {
    it("is a string constant", () => {
      Assert.strictEquals(Cause.TimeoutErrorTypeId, "~effect/Cause/TimeoutError")
    })
  })

  describe("IllegalArgumentError", () => {
    it("creates an error with _tag and message", () => {
      const error = new Cause.IllegalArgumentError("bad arg")
      Assert.strictEquals(error._tag, "IllegalArgumentError")
      Assert.strictEquals(error.message, "bad arg")
    })

    it("creates an error without message", () => {
      const error = new Cause.IllegalArgumentError()
      Assert.strictEquals(error._tag, "IllegalArgumentError")
    })

    it("is an instance of Error", () => {
      Assert.ok(new Cause.IllegalArgumentError() instanceof Error)
    })
  })

  describe("isIllegalArgumentError", () => {
    it("returns true for IllegalArgumentError instances", () => {
      Assert.isTrue(Cause.isIllegalArgumentError(new Cause.IllegalArgumentError()))
    })

    it("returns false for other values", () => {
      Assert.isFalse(Cause.isIllegalArgumentError("nope"))
      Assert.isFalse(Cause.isIllegalArgumentError(new Error()))
    })
  })

  describe("IllegalArgumentErrorTypeId", () => {
    it("is a string constant", () => {
      Assert.strictEquals(Cause.IllegalArgumentErrorTypeId, "~effect/Cause/IllegalArgumentError")
    })
  })

  describe("ExceededCapacityError", () => {
    it("creates an error with _tag and message", () => {
      const error = new Cause.ExceededCapacityError("queue full")
      Assert.strictEquals(error._tag, "ExceededCapacityError")
      Assert.strictEquals(error.message, "queue full")
    })

    it("creates an error without message", () => {
      const error = new Cause.ExceededCapacityError()
      Assert.strictEquals(error._tag, "ExceededCapacityError")
    })

    it("is an instance of Error", () => {
      Assert.ok(new Cause.ExceededCapacityError() instanceof Error)
    })
  })

  describe("isExceededCapacityError", () => {
    it("returns true for ExceededCapacityError instances", () => {
      Assert.isTrue(Cause.isExceededCapacityError(new Cause.ExceededCapacityError()))
    })

    it("returns false for other values", () => {
      Assert.isFalse(Cause.isExceededCapacityError("nope"))
      Assert.isFalse(Cause.isExceededCapacityError(new Error()))
    })
  })

  describe("ExceededCapacityErrorTypeId", () => {
    it("is a string constant", () => {
      Assert.strictEquals(Cause.ExceededCapacityErrorTypeId, "~effect/Cause/ExceededCapacityError")
    })
  })

  describe("UnknownError", () => {
    it("creates an error with cause and message", () => {
      const error = new Cause.UnknownError("original", "wrapper message")
      Assert.strictEquals(error._tag, "UnknownError")
      Assert.strictEquals(error.message, "wrapper message")
    })

    it("stores the original cause", () => {
      const original = { raw: true }
      const error = new Cause.UnknownError(original)
      Assert.strictEquals(error._tag, "UnknownError")
    })

    it("is an instance of Error", () => {
      Assert.ok(new Cause.UnknownError("x") instanceof Error)
    })
  })

  describe("isUnknownError", () => {
    it("returns true for UnknownError instances", () => {
      Assert.isTrue(Cause.isUnknownError(new Cause.UnknownError("x")))
    })

    it("returns false for other values", () => {
      Assert.isFalse(Cause.isUnknownError("nope"))
      Assert.isFalse(Cause.isUnknownError(new Error()))
    })
  })

  describe("UnknownErrorTypeId", () => {
    it("is a string constant", () => {
      Assert.strictEquals(Cause.UnknownErrorTypeId, "~effect/Cause/UnknownError")
    })
  })
})
