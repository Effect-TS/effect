/**
 * The environment tests run in: the layers of the simulated world a test or
 * setup gets by default ({@link layer}), and of the live one ({@link live}),
 * as ZIO's `testEnvironment` and `liveEnvironment` are.
 *
 * **Details**
 *
 * - Every test and every setup (`Test.provideShared`, `Test.aroundAll`) gets
 *   an environment of its own, built from {@link layer} for it alone: a
 *   shared service gets a clock of its own, apart from its tests' clocks.
 * - What a spec provides wins over it. Sharing an environment, or running
 *   live, is said by providing these layers: provide {@link live} to run with
 *   the live clock (`Test.live` is the shortcut), and provide {@link layer}
 *   with `Test.provideShared` to share one environment between a suite's
 *   setup and its tests.
 *
 * **Example** (Choosing the environment of a suite)
 *
 * ```ts
 * import { Layer } from "effect"
 * import { Test, TestEnvironment } from "effect/testing"
 *
 * // a service that expires its entries in the background
 * declare const Cache: { readonly layer: Layer.Layer<never> }
 * declare const tests: ReadonlyArray<Test.Spec<never>>
 *
 * // setup and each test get an environment of their own
 * export const own = Test.suite("cache", tests).pipe(
 *   Test.provideShared(Cache.layer)
 * ) satisfies Test.Spec<never>
 *
 * // the cache and the tests share one environment: a test's TestClock.adjust drives the cache
 * export const shared = Test.suite("cache", tests).pipe(
 *   Test.provideShared(Cache.layer.pipe(Layer.provideMerge(TestEnvironment.layer))),
 *   Test.sequential
 * ) satisfies Test.Spec<never>
 *
 * // everything beneath runs live
 * export const live = Test.suite("cache", tests).pipe(
 *   Test.provideShared(Cache.layer),
 *   Test.live
 * ) satisfies Test.Spec<never>
 *
 * // only the cache runs live; the tests get test environments of their own
 * export const liveCache = Test.suite("cache", tests).pipe(
 *   Test.provideShared(Cache.layer.pipe(Layer.provide(TestEnvironment.live)))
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
import * as TestSystem from "./TestSystem.ts"

/**
 * The services of a test environment.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type TestEnvironment = TestClock.TestClock | TestConsole.TestConsole

/**
 * A test environment: a `TestClock`, a `TestConsole`, a `TestLogger`, a
 * `TestRandom` and a `TestSystem`, as ZIO's `testEnvironment`.
 *
 * **Details**
 *
 * Every test and every setup gets one of its own by default. What a test or
 * setup logs is recorded on it as `TestAnnotation.output`, also when tests
 * share an environment; the logs of setup go with the tests it fails when it
 * fails. What it writes to its `TestConsole` stays there, for the test to
 * check (`TestConsole.logLines`), and is not recorded.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layer: Layer.Layer<TestEnvironment> = Layer.mergeAll(
  TestClock.layer(),
  TestConsole.layer,
  TestLogger.layer,
  TestRandom.layer(),
  TestSystem.layer()
)

/**
 * The live clock, console and random generator, which replace those of a
 * test environment where provided (`Test.live`, `Test.provide`). Logs are
 * still recorded by the `TestLogger` of the environment beneath, and
 * environment variables are read through its `TestSystem`, which reads those
 * of the process unless a test changes them.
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
