import { assert, it } from "@effect/vitest"
import { Cause, Effect, Schema } from "effect"
import * as Rpc from "effect/rpc/RpcSerialization"
import { TestFailure } from "effect/testing"
import { TestResult } from "effect/testing/runner"

it.effect("transports foreign assertions without evaluating accessors", () =>
  Effect.gen(function*() {
    const binary = yield* Effect.provide(Rpc.RpcSerialization, Rpc.layerSchemaBinary())
    for (const transport of [Rpc.json, binary]) {
      const codec = transport.codecFor(TestResult.FailureCause)
      for (const key of ["name", "message", "stack", "cause", "actual", "expected", "showDiff"]) {
        const error = Object.assign(new Error("original"), {
          name: "AssertionError",
          code: "ERR_ASSERTION",
          actual: 1,
          expected: 2
        })
        let reads = 0
        Object.defineProperty(error, key, {
          get() {
            reads++
            throw new Error("getter")
          }
        })
        const wire = yield* Schema.encodeEffect(codec)(Cause.die(error))
        const decoded = Cause.squash(yield* Schema.decodeEffect(codec)(wire))
        assert.strictEqual(reads, 0)
        if (!(decoded instanceof TestFailure.AssertionError)) return assert.fail("lost assertion")
        assert.strictEqual(decoded.message, key === "message" ? "Assertion failed" : "original")
      }
      let reads = 0
      class Foreign extends Error {
        readonly actual = 1
        readonly expected = 2
        override get name() {
          reads++
          return "AssertionError"
        }
      }
      const foreign = new Foreign("original")
      const encoded = yield* Schema.encodeEffect(codec)(Cause.die(foreign))
      const assertion = Cause.squash(yield* Schema.decodeEffect(codec)(encoded))
      if (!(assertion instanceof TestFailure.AssertionError)) return assert.fail("lost assertion")
      assert.strictEqual(reads, 0)
      assert.isFalse(Object.hasOwn(foreign, "name"))
      assert.strictEqual(assertion.stack, foreign.stack)
      const hidden = Object.assign(new Error("hidden"), {
        name: "AssertionError",
        showDiff: false,
        actual: 1,
        expected: 2,
        operator: "equal"
      })
      const wire = yield* Schema.encodeEffect(codec)(Cause.fail(hidden))
      const decoded = Cause.squash(yield* Schema.decodeEffect(codec)(wire))
      if (!(decoded instanceof TestFailure.AssertionError)) return assert.fail("lost assertion")
      assert.strictEqual(decoded.stack, hidden.stack)
      assert.isUndefined(decoded.actual)
      assert.isUndefined(decoded.expected)
      assert.isUndefined(decoded.operator)
    }
  }))
