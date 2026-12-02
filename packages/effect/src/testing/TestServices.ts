/**
 * The services tests run with. The runner builds them for every run of every
 * test, so tests that run at once never share a clock, a console or a random
 * generator; specs do not provide them. A test runs with {@link live} ones
 * instead when its settings say so (`live: true`), and a dynamic suite makes
 * its tests with the live ones.
 *
 * **Example** (A suite on the live clock)
 *
 * ```ts
 * import { Effect } from "effect"
 * import { Test } from "effect/testing"
 *
 * export default Test.register(function*() {
 *   yield* Test.suite({ label: "waits for real", live: true })(function*() {
 *     yield* Test.test("sleeps")(Effect.sleep("10 millis"))
 *   })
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
 * test services of a test whose settings say so (`live: true`). Logs are still
 * recorded by the `TestLogger` beneath, and the environment variables of a
 * test's settings are still read first.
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
