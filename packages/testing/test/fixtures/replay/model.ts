import { Arbitrary, Effect, Exit } from "effect"
import { Test, TestModel } from "effect/testing"

type Handle = TestModel.Reference<number>
const sequences = TestModel.commands({
  initial: Array<Handle>(),
  commands: [
    TestModel.command({
      name: "create",
      next: (model: ReadonlyArray<Handle>, _, ref) => [...model, ref],
      run: () => Effect.succeed(1)
    }),
    TestModel.command({
      name: "use",
      args: (model: ReadonlyArray<Handle>) => model.length === 0 ? undefined : Arbitrary.Constant(model[0]),
      run: (handle, resolve) => Effect.succeed(resolve(handle)),
      postcondition: (_, __, exit) => Exit.isSuccess(exit) && exit.value === 0
    })
  ]
})
export default Test.root([
  Test.model("fails")(sequences, { seed: 0, size: 20, runs: 1 })
])
