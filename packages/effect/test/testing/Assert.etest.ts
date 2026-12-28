import { Cause, Effect, FiberDiagnostics, Schema } from "effect"
import { Assert, Test, TestFailure } from "effect/testing"
import { TestResult } from "effect/testing/runner"

export default Test.root("Assert integration")(function*() {
  yield* Test.test("structured assertion failures survive the worker codec")(function*() {
    const error = Assert.throws(() => Assert.equals({ count: 1 }, { count: 2 }), Assert.AssertionError)
    const codec = Schema.toCodecJson(TestResult.FailureCause)
    const wire = Schema.encodeSync(codec)(Cause.die(error))
    const received = Cause.squash(Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(wire))))
    Assert.instanceOf(received, TestFailure.AssertionError)
    Assert.strictEquals(received.operator, "equals")
    Assert.equals(received.actual, { count: 1 })
    Assert.equals(received.expected, { count: 2 })
    Assert.includes(Assert.present(received.stack), "Assert.etest.ts")
  })

  yield* Test.test("a failure renders the fiber without walking the supervisor")(function*() {
    const fiber = yield* Effect.forkChild(Effect.never).pipe(Effect.withSupervisor(FiberDiagnostics.makeUnsafe()))
    const error = Assert.throws(() => Assert.equals<unknown>(fiber, 1), Assert.AssertionError)
    Assert.includes(error.message, `Fiber(${fiber.id})`)
    Assert.lessThan(error.message.length, 200)
  })
})
