import { assert } from "@effect/vitest"

import { Config, ConfigProvider, Effect, Option, Stream } from "effect"

import { Test, TestExecutor, TestResult, TestSystem } from "effect/testing"

// Runs specs where the environment of the process is `env`, and returns the
// result of each test
const resultsOf = (
  spec: Test.Spec<never>,
  env: Record<string, string> = {},
  options?: TestExecutor.RunOptions
) =>
  Stream.runCollect(TestExecutor.stream(spec, options)).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(env)),
    Effect.map((events) => events.flatMap((event) => event._tag === "TestEnded" ? [event.result] : []))
  )

const readHome = Config.option(Config.String("HOME"))

export const testSystem = Test.suite("TestSystem", [
  Test.test("a test reads the variables it sets", function*() {
    yield* TestSystem.putEnv("PORT", "8080")
    assert.strictEqual(yield* Config.Number("PORT"), 8080)
  }),
  Test.test("what a test sets stays with it", function*() {
    const results = yield* resultsOf(Test.suite("s", [
      Test.test("sets", TestSystem.putEnv("PORT", "8080")),
      Test.test("reads", function*() {
        assert.isTrue(Option.isNone(yield* Config.option(Config.String("PORT"))))
      })
    ]))
    assert.deepStrictEqual(results, [TestResult.succeeded, TestResult.succeeded])
  }),
  Test.test("other variables are those of the process, and a cleared one is missing", function*() {
    const results = yield* resultsOf(
      Test.suite("s", [
        Test.test("reads", function*() {
          assert.deepStrictEqual(yield* readHome, Option.some("/home/test"))
        }),
        Test.test("clears", function*() {
          yield* TestSystem.clearEnv("HOME")
          assert.isTrue(Option.isNone(yield* readHome))
          yield* TestSystem.putEnv("HOME", "/elsewhere")
          assert.deepStrictEqual(yield* readHome, Option.some("/elsewhere"))
        })
      ]),
      { HOME: "/home/test" }
    )
    assert.deepStrictEqual(results, [TestResult.succeeded, TestResult.succeeded])
  }),
  Test.test("Test.env sets variables beneath it, the one nearest to a test winning", function*() {
    const results = yield* resultsOf(
      Test.suite("s", [
        Test.test("inner", function*() {
          assert.strictEqual(yield* Config.String("REGION"), "us")
          assert.strictEqual(yield* Config.String("CURRENCY"), "EUR")
          yield* TestSystem.putEnv("REGION", "ap")
          assert.strictEqual(yield* Config.String("REGION"), "ap")
        }).pipe(Test.env({ REGION: "us" })),
        Test.test("outer", function*() {
          assert.strictEqual(yield* Config.String("REGION"), "eu")
        })
      ]).pipe(Test.env({ REGION: "eu", CURRENCY: "EUR" }))
    )
    assert.deepStrictEqual(results, [TestResult.succeeded, TestResult.succeeded])
  }),
  Test.test("a run's env settings are read over the process's, beneath Test.env", function*() {
    const results = yield* resultsOf(
      Test.suite("s", [
        Test.test("run", function*() {
          assert.strictEqual(yield* Config.String("REGION"), "eu")
          assert.deepStrictEqual(yield* readHome, Option.some("/home/test"))
          yield* TestSystem.clearEnv("REGION")
          assert.isTrue(Option.isNone(yield* Config.option(Config.String("REGION"))))
        }),
        Test.test("aspect", function*() {
          assert.strictEqual(yield* Config.String("REGION"), "us")
        }).pipe(Test.env({ REGION: "us" }))
      ]),
      { HOME: "/home/test", REGION: "process" },
      { settings: { env: { REGION: "eu" } } }
    )
    assert.deepStrictEqual(results, [TestResult.succeeded, TestResult.succeeded])
  }),
  Test.test("layer sets variables for the tests it is provided to", function*() {
    assert.strictEqual(yield* Config.String("MODE"), "test")
  }).pipe(Test.provide(TestSystem.layer({ env: { MODE: "test" } })))
]) satisfies Test.Spec<never>
