import { type Arbitrary, type Effect, hole, type Layer, type Scope } from "effect"
import { Test, TestConcurrent, type TestProperty } from "effect/testing"
import { describe, expect, it } from "tstyche"

describe("TestConcurrent", () => {
  it("infers operation inputs, observed errors and shared fixture requirements", () => {
    const programs = TestConcurrent.scenarios(hole<Arbitrary.Arbitrary<number>>(), { final: [0] })
    expect(programs).type.toBe<Arbitrary.Arbitrary<TestConcurrent.Scenario<number>>>()
    const model = hole<TestConcurrent.Model<number, number, string, "closed", Scope.Scope | "db" | "auth">>()
    const fixture = hole<Layer.Layer<"db", never, "pool">>()
    expect(TestConcurrent.run({ actors: [[1]], choices: [] }, model)).type.toBe<
      Effect.Effect<TestConcurrent.Report<number, string, "closed">, never, "db" | "auth">
    >()
    const conditional = { fixture: hole<boolean>() ? fixture : undefined }
    const annotated: TestConcurrent.Options<"db"> = {}
    expect(Test.concurrent("model")(programs, model)).type.toBe<Test.Spec<"db" | "auth">>()
    expect(Test.concurrent("model")(programs, model, conditional)).type.toBe<Test.Spec<"db" | "auth" | "pool">>()
    expect(Test.concurrent("model")(programs, model, annotated)).type.toBe<Test.Spec<"db" | "auth">>()
    expect(TestConcurrent.check(programs, model, conditional)).type.toBe<
      Effect.Effect<void, TestProperty.CheckError, "db" | "auth" | "pool">
    >()
    expect(TestConcurrent.check(programs, model, annotated)).type.toBe<
      Effect.Effect<void, TestProperty.CheckError, "db" | "auth">
    >()
    expect(TestConcurrent.check(programs, model, { fixture })).type.toBe<
      Effect.Effect<void, TestProperty.CheckError, "auth" | "pool">
    >()
    expect(Test.concurrent("model")(programs, model, { fixture })).type.toBe<Test.Spec<"auth" | "pool">>()
    expect(Test.concurrent({ label: "model", layer: hole<Layer.Layer<"pool">>() })(programs, model, { fixture }))
      .type.toBe<Test.Spec<"auth">>()
    expect(TestConcurrent.check).type.not.toBeCallableWith(
      programs,
      hole<TestConcurrent.Model<number, string, number>>()
    )
  })
})
