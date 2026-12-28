import { Effect, Exit, Fiber } from "effect"
import { Assert, Spy, Test } from "effect/testing"

export default Test.root("Spy integration")(function*() {
  const current = yield* Test.beforeEach(Effect.sync(() => Spy.make(() => Spy.effect(Effect.fail("busy")))))
  for (const retries of [0, 1, 2]) {
    yield* Test.test(`each attempt owns its spy with ${retries} retries`)(function*() {
      const load = yield* current
      const attempt = load()
      const result = yield* Effect.exit(Effect.retry(attempt, { times: retries }))
      Assert.isExitFailure(result)
      Assert.strictEquals(Spy.calls(load).length, 1)
      Assert.strictEquals(Spy.runs(attempt).length, retries + 1)
      Assert.allSatisfy(Spy.runs(attempt), (run) => run.exit !== undefined && Exit.isFailure(run.exit))
    })
  }

  yield* Test.test("interruption ends a running Effect spy")(function*() {
    const attempt = Spy.effect(Effect.never)
    const fiber = yield* Effect.forkChild(attempt, { startImmediately: true })
    yield* Fiber.interrupt(fiber)
    Assert.isTrue(Exit.hasInterrupts(Assert.present(Spy.runs(attempt)[0].exit)))
  })
})
