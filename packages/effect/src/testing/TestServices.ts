/**
 * The services tests run with. The runner builds them for every run of every
 * test, so tests that run at once never share a clock, a console or a random
 * generator; specs do not provide them. A layer of a spec that provides the
 * {@link live} ones runs the tests that see it on them instead.
 *
 * They are the tests' alone. What a suite runs itself, its `shared` layer,
 * its hooks and what makes its dynamic specs, runs with the live clock and random
 * generator, the environment variables of the suite's settings, and a
 * logger and a `TestConsole` of the suite.
 *
 * **Example** (A suite on the live clock)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test, TestServices } from "effect/testing"
 *
 * export default Test.root({ label: "waits for real", layer: TestServices.live })(function*() {
 *   yield* Test.test("sleeps")(Effect.sleep("10 millis"))
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Clock from "../Clock.ts"
import * as Console from "../Console.ts"
import * as Layer from "../Layer.ts"
import * as Random from "../Random.ts"
import * as TestClock from "./TestClock.ts"
import * as TestConsole from "./TestConsole.ts"
import * as TestEnvironment from "./TestEnvironment.ts"
import * as TestLogger from "./TestLogger.ts"
import * as TestRandom from "./TestRandom.ts"

/**
 * The services a test runs with, which {@link layer} provides.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type TestServices = TestClock.TestClock | TestConsole.TestConsole

/**
 * The services of a test: a `TestClock`, `TestConsole`, `TestLogger` and
 * `TestRandom`, and a `ConfigProvider` that reads the environment variables
 * of its settings first (`TestEnvironment.layer`). Logs are
 * recorded on the test as its output, while what it writes to its
 * `TestConsole` stays there for the test to check.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layer: Layer.Layer<TestServices> = Layer.mergeAll(
  TestClock.layer(),
  TestConsole.layer,
  TestLogger.layer,
  TestRandom.layer(),
  TestEnvironment.layer
)

/**
 * The live clock, console and random generator, which replace those of the
 * test services of what sees it, as the layer of a suite or a test.
 * Logs are still recorded by the `TestLogger` beneath, and the environment
 * variables of a test's settings are still read first.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const live: Layer.Layer<never> = Layer.mergeAll(
  Layer.succeed(Clock.Clock, Clock.Clock.defaultValue()),
  Layer.succeed(Console.Console, Console.Console.defaultValue()),
  Layer.succeed(Random.Random, Random.Random.defaultValue())
)
