import { assert } from "@effect/vitest"

import { Cause, Config, ConfigProvider, Duration, Effect, Option, Schema, Stream } from "effect"

import { Test, TestAnnotation, type TestEvent, TestExecutor, TestResult, TestSettings } from "effect/testing"

// Runs specs with the given settings, and returns how each test ended
const endedOf = (spec: Test.Spec<never>, settings: TestSettings.Overrides) =>
  Effect.map(
    Stream.runCollect(TestExecutor.stream(spec, { settings })),
    (events) => events.filter((event): event is TestEvent.TestEnded => event._tag === "TestEnded")
  )

// Runs specs with the given settings where the environment of the process is
// `processEnv`, and returns the result of each test
const resultsOf = (spec: Test.Spec<never>, settings: TestSettings.Overrides, processEnv: Record<string, string>) =>
  Stream.runCollect(TestExecutor.stream(spec, { settings })).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(processEnv)),
    Effect.map((events) => events.flatMap((event) => event._tag === "TestEnded" ? [event.result] : []))
  )

const read = (name: string) => Config.option(Config.String(name))

// A body that fails its first `failures` runs, then passes
const failingTimes = (failures: number) => {
  let runs = 0
  return Effect.suspend(() => ++runs <= failures ? Effect.fail(runs) : Effect.void)
}

export const testSettings = Test.suite("TestSettings", [
  Test.test("a run's settings give every test its timeout, retries and repeats", function*() {
    let repeated = 0
    const [hangs, flaky, repeats] = yield* endedOf(
      Test.suite("s", [
        Test.test("hangs", Effect.never),
        Test.test("flaky", failingTimes(2)),
        Test.test("repeats", Effect.sync(() => repeated++))
      ]),
      { timeout: Duration.millis(10), retries: 2, repeats: 3 }
    )
    assert.instanceOf(Cause.squash((hangs.result as TestResult.Failure).cause), Cause.TimeoutError)
    assert.strictEqual(flaky.result._tag, "Succeeded")
    assert.strictEqual(TestAnnotation.get(flaky.annotations, TestAnnotation.retried), 2)
    assert.strictEqual(repeats.result._tag, "Succeeded")
    assert.strictEqual(repeated, 3)
  }),
  Test.test("the aspect nearest to a test wins over its suite's and its run's", function*() {
    const [raised, lowered, retried] = yield* endedOf(
      Test.suite("s", [
        // sleeps on the live clock, as timeouts run on it
        Test.test("raised", Effect.sleep(30)).pipe(Test.timeout("1 second"), Test.live),
        Test.test("lowered", Effect.never).pipe(Test.timeout(5)),
        Test.test("retried", failingTimes(1)).pipe(Test.retries(1))
      ]).pipe(Test.timeout(20), Test.retries(0)),
      { timeout: Duration.millis(10), retries: 3 }
    )
    assert.strictEqual(raised.result._tag, "Succeeded")
    assert.strictEqual(lowered.result._tag, "Failed")
    assert.strictEqual(TestAnnotation.get(lowered.annotations, TestAnnotation.retried), 0)
    assert.strictEqual(retried.result._tag, "Succeeded")
  }),
  Test.test("a test without overrides runs with the defaults", function*() {
    let read: TestSettings.Settings | undefined
    yield* endedOf(
      Test.test(
        "reads",
        Effect.map(Effect.service(TestSettings.CurrentSettings), (settings) => {
          read = settings
        })
      ),
      {}
    )
    assert.deepStrictEqual(read, TestSettings.defaults)
  }),
  Test.test("a test reads its settings as it runs", function*() {
    let read: TestSettings.Settings | undefined
    yield* endedOf(
      Test.test(
        "reads",
        Effect.map(Effect.service(TestSettings.CurrentSettings), (settings) => {
          read = settings
        })
      ).pipe(Test.timeout("1 second")),
      { runs: 50, shrinks: 5 }
    )
    assert.deepStrictEqual(read, { ...TestSettings.defaults, runs: 50, shrinks: 5, timeout: Duration.seconds(1) })
  }),
  Test.test("settings cross to workers as data", function*() {
    const codec = Schema.toCodecJson(TestExecutor.RunOptions)
    const options = Schema.decodeUnknownSync(codec)({ settings: { timeout: "5 seconds", runs: 200 } })
    assert.deepStrictEqual(options.settings, { timeout: Duration.seconds(5), runs: 200 })
    assert.deepStrictEqual(Schema.decodeUnknownSync(codec)(Schema.encodeSync(codec)(options)), options)
  }),
  Test.suite("env", [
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
]) satisfies Test.Spec<never>
