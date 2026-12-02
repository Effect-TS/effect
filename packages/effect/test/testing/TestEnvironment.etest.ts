import { assert } from "@effect/vitest"

import { Config, ConfigProvider, Effect, Option, Stream } from "effect"

import { Test, TestExecutor, TestResult, TestSettings } from "effect/testing"

// Runs specs with the given settings where the variables of the process are
// `processEnv`, and returns the result of each test
const resultsOf = (spec: Test.Spec<never>, settings: TestSettings.Overrides, processEnv: Record<string, string>) =>
  Stream.runCollect(TestExecutor.stream(spec, { settings })).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(processEnv)),
    Effect.map((events) => events.flatMap((event) => event._tag === "TestEnded" ? [event.result] : []))
  )

const read = (name: string) => Config.option(Config.String(name))

export default Test.register(function*() {
  yield* Test.suite("TestEnvironment", [
    Test.test("tests read their env through Config, over the process's, the nearest variable winning", function*() {
      const results = yield* resultsOf(
        Test.suite("s", [
          Test.test("inner", function*() {
            assert.deepStrictEqual(yield* read("REGION"), Option.some("us"))
            assert.deepStrictEqual(yield* read("CURRENCY"), Option.some("EUR"))
            assert.deepStrictEqual(yield* read("HOME"), Option.some("/home/test"))
          }).pipe(Test.env({ REGION: "us" })),
          Test.test("outer", function*() {
            assert.deepStrictEqual(yield* read("REGION"), Option.some("eu"))
          })
        ]).pipe(Test.env({ REGION: "eu" })),
        { env: { REGION: "run", CURRENCY: "EUR" } },
        { HOME: "/home/test", REGION: "process" }
      )
      assert.deepStrictEqual(results, [TestResult.succeeded, TestResult.succeeded])
    }),
    Test.test("null unsets a variable, whether outer or the process's", function*() {
      const results = yield* resultsOf(
        Test.test("unset", function*() {
          assert.isTrue(Option.isNone(yield* read("REGION")))
          assert.isTrue(Option.isNone(yield* read("HOME")))
        }).pipe(Test.env({ REGION: null, HOME: null })),
        { env: { REGION: "eu" } },
        { HOME: "/home/test" }
      )
      assert.deepStrictEqual(results, [TestResult.succeeded])
    }),
    Test.test("a step of a test changes its env in a scope of its own", function*() {
      const inStep = yield* read("MODE").pipe(
        Effect.updateService(TestSettings.CurrentSettings, (settings) => ({ ...settings, env: { MODE: "step" } }))
      )
      assert.deepStrictEqual(inStep, Option.some("step"))
      assert.deepStrictEqual(yield* read("MODE"), Option.some("test"))
    }).pipe(Test.env({ MODE: "test" }))
  ])
})
