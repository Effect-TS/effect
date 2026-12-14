import { Arbitrary, type Effect, type Exit, hole, type Scope } from "effect"
import { describe, expect, it } from "tstyche"

import { TestModel } from "effect/testing"

describe("TestModel", () => {
  it("infers commands, references and requirements", () => {
    type Model = ReadonlyArray<TestModel.Reference<string>>
    const resolveNumber = hole<TestModel.Resolve>()
    const open = TestModel.command({
      name: "open",
      next: (model: Model, args, account) => {
        expect(args).type.toBe<undefined>()
        expect(account).type.toBe<TestModel.Reference<string>>()
        return [...model, account]
      },
      run: () => hole<Effect.Effect<string, never, "a">>()
    })
    expect(open).type.toBe<TestModel.Command<Model, undefined, string, never, "a">>()

    const deposit = TestModel.command({
      name: "deposit",
      args: (model: Model) =>
        Arbitrary.all({ account: Arbitrary.Constant(model[0]!), amounts: Arbitrary.array(Arbitrary.Constant(1)) }),
      run: (args, resolve) => {
        expect(args).type.toBe<{ account: TestModel.Reference<string>; amounts: Array<1> }>()
        expect(resolve(args.account)).type.toBe<string>()
        return hole<Effect.Effect<void, "error", "b">>()
      },
      postcondition: (_, args, exit, resolve) => {
        expect(args.account).type.toBe<TestModel.Reference<string>>()
        expect(exit).type.toBe<Exit.Exit<void, "error">>()
        expect(resolve).type.toBe<TestModel.Resolve>()
        return true
      }
    })

    expect(resolveNumber).type.not.toBeCallableWith("account")

    const read = TestModel.command({
      name: "read",
      run: () => hole<Effect.Effect<number, never, "c">>(),
      postcondition: (_: Model, __, exit) => {
        expect(exit).type.toBe<Exit.Exit<number, never>>()
        return hole<Effect.Effect<boolean, "mismatch", "d">>()
      }
    })
    expect(read).type.toBe<TestModel.Command<Model, undefined, number, never, "c" | "d">>()

    // Callbacks must accept every generated argument.
    expect(TestModel.command).type.not.toBeCallableWith({
      name: "use",
      args: (_: number) => hole<Arbitrary.Arbitrary<string | number>>(),
      run: (_value: string) => hole<Effect.Effect<string>>()
    })
    // Arguments other than `undefined` need a generator.
    expect(TestModel.command).type.not.toBeCallableWith({
      name: "number",
      next: (model: number, value: number) => model + value,
      run: (_value: number) => hole<Effect.Effect<string>>()
    })
    // Callbacks may be passed as `undefined` to omit them.
    expect(TestModel.command({
      name: "step",
      args: undefined,
      precondition: undefined,
      next: undefined,
      postcondition: undefined,
      run: () => hole<Effect.Effect<void>>()
    })).type.toBe<TestModel.Command<unknown, undefined, void, never, never>>()

    const commands = TestModel.commands({
      initial: [] as Model,
      commands: [open, deposit],
      invariant: (model, resolve) => {
        expect(model).type.toBe<Model>()
        expect(model.map(resolve)).type.toBe<Array<string>>()
        return true
      }
    })
    expect(commands).type.toBe<Arbitrary.Arbitrary<TestModel.Commands<Model, "a" | "b">>>()
    expect(TestModel.run(hole<TestModel.Commands<Model, "a" | "b">>())).type.toBe<
      Effect.Effect<TestModel.CommandsRun<Model>, TestModel.CommandsFailure<Model>, "a" | "b">
    >()
  })

  it("provides the scope for a sequence", () => {
    expect(TestModel.run(hole<TestModel.Commands<number, Scope.Scope | "db">>())).type.toBe<
      Effect.Effect<TestModel.CommandsRun<number>, TestModel.CommandsFailure<number>, "db">
    >()
  })

  it("infers state and element types for unfold", () => {
    const sequence = Arbitrary.unfold({
      initial: () => 0,
      generate: (state) => Arbitrary.Constant(String(state)),
      next: (state, value) => {
        expect(state).type.toBe<number>()
        expect(value).type.toBe<string>()
        return state + 1
      }
    })
    expect(sequence).type.toBe<Arbitrary.Arbitrary<Array<string>>>()
  })
})
