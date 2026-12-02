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
  yield* Test.suite("TestEnvironment")(function*() {
    yield* Test.test("tests read their env through Config, over the process's, the nearest variable winning")(
      function*() {
        const results = yield* resultsOf(
          Test.suite({ label: "s", env: { REGION: "eu" } })([
            Test.test({ label: "inner", env: { REGION: "us" } })(function*() {
              assert.deepStrictEqual(yield* read("REGION"), Option.some("us"))
              assert.deepStrictEqual(yield* read("CURRENCY"), Option.some("EUR"))
              assert.deepStrictEqual(yield* read("HOME"), Option.some("/home/test"))
            }),
            Test.test("outer")(function*() {
              assert.deepStrictEqual(yield* read("REGION"), Option.some("eu"))
            })
          ]),
          { env: { REGION: "run", CURRENCY: "EUR" } },
          { HOME: "/home/test", REGION: "process" }
        )
        assert.deepStrictEqual(results, [TestResult.succeeded, TestResult.succeeded])
      }
    )

    yield* Test.test("null unsets a variable, whether outer or the process's")(function*() {
      const results = yield* resultsOf(
        Test.test({ label: "unset", env: { REGION: null, HOME: null } })(function*() {
          assert.isTrue(Option.isNone(yield* read("REGION")))
          assert.isTrue(Option.isNone(yield* read("HOME")))
        }),
        { env: { REGION: "eu" } },
        { HOME: "/home/test" }
      )
      assert.deepStrictEqual(results, [TestResult.succeeded])
    })

    yield* Test.test({ label: "a step of a test changes its env in a scope of its own", env: { MODE: "test" } })(
      function*() {
        const inStep = yield* read("MODE").pipe(
          Effect.updateService(TestSettings.CurrentSettings, (settings) => ({ ...settings, env: { MODE: "step" } }))
        )
        assert.deepStrictEqual(inStep, Option.some("step"))
        assert.deepStrictEqual(yield* read("MODE"), Option.some("test"))
      }
    )
  })
})
