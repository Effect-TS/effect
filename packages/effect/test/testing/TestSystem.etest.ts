import { assert } from "@effect/vitest"

import { Config, ConfigProvider, Effect, Option, Stream } from "effect"

import { Test, TestExecutor, TestResult, TestSystem } from "effect/testing"

// Runs specs where the environment of the process is `env`, and returns the
// result of each test
const resultsOf = (spec: Test.Spec<never>, env: Record<string, string> = {}) =>
  Stream.runCollect(TestExecutor.stream(spec)).pipe(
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
  Test.test("layer sets variables for the tests it is provided to", function*() {
    assert.strictEqual(yield* Config.String("MODE"), "test")
  }).pipe(Test.provide(TestSystem.layer({ env: { MODE: "test" } })))
]) satisfies Test.Spec<never>
