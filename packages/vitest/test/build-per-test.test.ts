import { afterAll, describe, layer } from "@effect/vitest"
import { Clock, Context, Effect, Layer } from "effect"
import { Assert, TestClock } from "effect/testing"

describe("buildPerTest", { concurrent: false }, () => {
  let sharedBuilds = 0
  let nextPerTestId = 0
  const releasedPerTestIds: Array<number> = []

  class Shared extends Context.Service<Shared, "shared">()("BuildPerTestShared") {
    static readonly layer = Layer.effect(Shared)(
      Effect.sync(() => {
        sharedBuilds++
        return "shared" as const
      })
    )
  }

  class PerTest extends Context.Service<PerTest, { readonly id: number }>()("BuildPerTestPerTest") {
    static readonly layer = Layer.effect(PerTest)(
      Effect.flatMap(Shared, () =>
        Effect.acquireRelease(
          Effect.sync(() => ({ id: ++nextPerTestId })),
          ({ id }) =>
            Effect.sync(() => {
              releasedPerTestIds.push(id)
            })
        ))
    )
  }

  layer(Shared.layer)("shared", (it) => {
    it.layer(PerTest.layer, { buildPerTest: true })("per test", (it) => {
      it.effect("builds the layer for the test", () =>
        Effect.gen(function*() {
          const perTest = yield* PerTest

          Assert.strictEquals(perTest.id, 1)
          Assert.equals(releasedPerTestIds, [])
        }))

      it.effect("rebuilds the layer once the previous test released it", () =>
        Effect.gen(function*() {
          const perTest = yield* PerTest

          Assert.strictEquals(perTest.id, 2)
          Assert.equals(releasedPerTestIds, [1])
        }))

      it.layer(Layer.empty)((it) => {
        it.effect.each([3, 4])("rebuilds the layer for nested test %s", (id) =>
          Effect.gen(function*() {
            const perTest = yield* PerTest

            Assert.strictEquals(perTest.id, id)
          }))
      })
    })

    afterAll(() => {
      Assert.equals(sharedBuilds, 1)
      Assert.equals(releasedPerTestIds, [1, 2, 3, 4])
    })
  })
})

layer(Layer.empty, { buildPerTest: true })("top-level buildPerTest", (it) => {
  it.effect.each([1, 2])("provides new test services for test %s", () =>
    Effect.gen(function*() {
      Assert.strictEquals(yield* Clock.currentTimeMillis, 0)
      yield* TestClock.adjust("1 second")
    }))
})
