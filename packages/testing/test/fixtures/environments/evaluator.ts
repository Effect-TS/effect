import { Effect, Layer } from "effect"
import { Test } from "effect/testing"
import { TestLoader } from "effect/testing/runner"

export default Layer.succeed(TestLoader.Evaluator)({
  format: "fixture",
  make: () =>
    Effect.succeed((module) =>
      Effect.succeed({
        default: Test.root("fixture")([Test.test(module.code)(Effect.void)])
      })
    )
})
