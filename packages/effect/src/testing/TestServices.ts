/**
 * The services tests run with. Every test and every setup gets its own
 * instance of {@link layer}, and what a spec provides wins over it: provide
 * {@link live} to run live, or {@link layer} with `Test.provideShared` to share
 * one set of services between a suite's setup and its tests.
 *
 * **Example** (Choosing the services of a suite)
 *
 * ```ts
 * import { Layer } from "effect"
 * import { Test, TestServices } from "effect/testing"
 *
 * // a service that expires its entries in the background
 * declare const Cache: { readonly layer: Layer.Layer<never> }
 * declare const tests: ReadonlyArray<Test.Spec<never>>
 *
 * // the cache and the tests share one set of services: a test's TestClock.adjust drives the cache
 * export const shared = Test.suite("cache", tests).pipe(
 *   Test.provideShared(Cache.layer.pipe(Layer.provideMerge(TestServices.layer))),
 *   Test.sequential
 * ) satisfies Test.Spec<never>
 *
 * // only the cache runs live; the tests get test services of their own
 * export const liveCache = Test.suite("cache", tests).pipe(
 *   Test.provideShared(Cache.layer.pipe(Layer.provide(TestServices.live)))
 * ) satisfies Test.Spec<never>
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
import * as TestLogger from "./TestLogger.ts"
import * as TestRandom from "./TestRandom.ts"
import * as TestSettings from "./TestSettings.ts"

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
 * of its settings first (`TestSettings.layerConfigProvider`). Logs are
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
  TestSettings.layerConfigProvider
)

/**
 * The live clock, console and random generator, which replace those of the
 * test services where provided (`Test.live`, `Test.provide`). Logs are still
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
