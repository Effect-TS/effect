/**
 * The environment tests run in. Every test and every setup gets its own
 * instance of {@link layer}, and what a spec provides wins over it: provide
 * {@link live} to run live, or {@link layer} with `Test.provideShared` to share
 * one environment between a suite's setup and its tests.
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
 * // the cache and the tests share one environment: a test's TestClock.adjust drives the cache
 * export const shared = Test.suite("cache", tests).pipe(
 *   Test.provideShared(Cache.layer.pipe(Layer.provideMerge(TestEnvironment.layer))),
 *   Test.sequential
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
import * as ConfigProvider from "../ConfigProvider.ts"
import * as Console from "../Console.ts"
import * as Effect from "../Effect.ts"
import * as Layer from "../Layer.ts"
import * as Random from "../Random.ts"
import * as TestClock from "./TestClock.ts"
import * as TestConsole from "./TestConsole.ts"
import * as TestLogger from "./TestLogger.ts"
import * as TestRandom from "./TestRandom.ts"
import * as TestSettings from "./TestSettings.ts"

/**
 * The services of a test environment.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export type TestEnvironment = TestClock.TestClock | TestConsole.TestConsole

// The variables of a test's settings, as a provider: those set, and those
// unset (`null`), which hide the provider in place
interface EnvProvider {
  readonly provider: ConfigProvider.ConfigProvider
  readonly unset: ReadonlySet<string>
}
const envProviders = new WeakMap<TestSettings.Settings["env"], EnvProvider>()
const envProviderOf = (env: TestSettings.Settings["env"]): EnvProvider => {
  let cached = envProviders.get(env)
  if (cached === undefined) {
    const set: Record<string, string> = {}
    const unset = new Set<string>()
    for (const [name, value] of Object.entries(env)) {
      if (value === null) unset.add(name)
      else set[name] = value
    }
    cached = { provider: ConfigProvider.fromEnvRecord(set), unset }
    envProviders.set(env, cached)
  }
  return cached
}

// A provider that reads the environment variables of the settings of the test
// reading them, then the provider in place where it is built
const settingsEnv: Layer.Layer<never> = Layer.effect(
  ConfigProvider.ConfigProvider,
  Effect.map(
    Effect.service(ConfigProvider.ConfigProvider),
    (fallback) =>
      ConfigProvider.make((path) =>
        Effect.flatMap(Effect.service(TestSettings.CurrentSettings), (settings) => {
          const { provider, unset } = envProviderOf(settings.env)
          return Effect.flatMap(
            provider.load(path),
            (node) =>
              node !== undefined || unset.has(path.map(String).join("_")) ? Effect.succeed(node) : fallback.load(path)
          )
        })
      )
  )
)

/**
 * A test environment: a `TestClock`, `TestConsole`, `TestLogger` and
 * `TestRandom`, and a `ConfigProvider` that reads the environment variables
 * of the test's settings (`TestSettings`) before the process's. Logs are
 * recorded on the test as its output, while what it writes to its
 * `TestConsole` stays there for the test to check.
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
  settingsEnv
)

/**
 * The live clock, console and random generator, which replace those of a
 * test environment where provided (`Test.live`, `Test.provide`). Logs are
 * still recorded by the `TestLogger` of the environment beneath, and the
 * environment variables of a test's settings are still read first.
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
