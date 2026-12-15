import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { TestContext, TestError } from "vitest"

type Reported = ReadonlyArray<TestError>

// The tests fail on purpose and `fails` turns their failure into a pass, so the
// errors Vitest recorded are copied here for the last test to read.
describe("failure reporting", { concurrent: false }, () => {
  const reported = new Map<string, Reported>()
  const record = (ctx: TestContext) =>
    ctx.onTestFinished(({ task }) => {
      // Copied: Vitest empties the list once `fails` has turned the failure into a pass.
      reported.set(task.name, [...task.result?.errors ?? []])
    })
  const summary = (name: string) => (reported.get(name) ?? []).map((error) => `${error.name}: ${error.message}`)

  it.effect.fails("a defect that is not an Error", (ctx) =>
    Effect.suspend(() => {
      record(ctx)
      return Effect.die("string-defect")
    }))

  it.effect.fails("a defect that is an Error", (ctx) =>
    Effect.suspend(() => {
      record(ctx)
      return Effect.die(new TypeError("error-defect"))
    }))

  it.effect.fails("a typed failure that is not an Error", (ctx) =>
    Effect.suspend(() => {
      record(ctx)
      return Effect.fail({ _tag: "Boom" })
    }))

  it.live.fails("a body defect and a finalizer defect", (ctx) =>
    Effect.scoped(Effect.gen(function*() {
      record(ctx)
      yield* Effect.addFinalizer(() => Effect.die("finalizer-defect"))
      return yield* Effect.die("body-defect")
    })))

  it.live.fails("a finalizer defect after a timeout", (ctx) =>
    Effect.scoped(Effect.gen(function*() {
      record(ctx)
      yield* Effect.addFinalizer(() => Effect.die("finalizer-defect"))
      return yield* Effect.never
    })), { timeout: 75 })

  it.live.fails("a clean finalizer after a timeout", (ctx) =>
    Effect.scoped(Effect.gen(function*() {
      record(ctx)
      yield* Effect.addFinalizer(() => Effect.void)
      return yield* Effect.never
    })), { timeout: 75 })

  it("reports each failure as an Error Vitest can print", () => {
    assert.deepStrictEqual(summary("a defect that is not an Error"), ["Error: string-defect"])
    assert.isTrue(reported.get("a defect that is not an Error")?.[0]?.stack?.startsWith("Error: string-defect"))
    assert.deepStrictEqual(summary("a defect that is an Error"), ["TypeError: error-defect"])
    assert.deepStrictEqual(summary("a typed failure that is not an Error"), ["Error: {\"_tag\":\"Boom\"}"])
  })

  it("reports a body defect together with a finalizer defect", () => {
    assert.deepStrictEqual(summary("a body defect and a finalizer defect"), [
      "Error: body-defect",
      "Error: finalizer-defect"
    ])
  })

  it("reports a finalizer defect after a timeout next to the timeout", () => {
    assert.deepStrictEqual(summary("a finalizer defect after a timeout").map((line) => line.split("\n")[0]), [
      "TestTimeoutError: Test timed out in 75ms.",
      "Error: finalizer-defect"
    ])
    assert.deepStrictEqual(summary("a clean finalizer after a timeout").map((line) => line.split("\n")[0]), [
      "TestTimeoutError: Test timed out in 75ms."
    ])
  })
})
