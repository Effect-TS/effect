/**
 * The settings a test runs with: its timeout, retries and repeats, how many
 * values its property checks try, and its environment variables. Every test
 * starts with {@link defaults}, overridden by its run
 * (`TestExecutor.RunOptions`), and aspects such as `Test.timeout` change them
 * for the tests beneath; the setting nearest to a test wins.
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as ConfigProvider from "../ConfigProvider.ts"
import * as Context from "../Context.ts"
import * as Duration from "../Duration.ts"
import * as Effect from "../Effect.ts"
import * as Layer from "../Layer.ts"
import * as Schema from "../Schema.ts"
import * as Struct from "../Struct.ts"

/**
 * The settings a test runs with.
 *
 * **Details**
 *
 * - `timeout`: the longest a single run of a test may take, in real time.
 * - `retries`: how many more times a test runs after it fails.
 * - `repeats`: how many times in a row a test has to pass.
 * - `runs`, `shrinks` and `size`: how many values a property check tries,
 *   how many times it shrinks a failing one, and how large the values it
 *   draws grow (`TestProperty.check`).
 * - `env`: environment variables the test reads through `Config`, over those
 *   of the process; `null` unsets one. Unlike the other settings, which a
 *   nearer one replaces, `env` is overridden one variable at a time.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export const Settings = Schema.Struct({
  timeout: Schema.DurationFromString,
  retries: Schema.Number,
  repeats: Schema.Number,
  runs: Schema.Number,
  shrinks: Schema.Number,
  size: Schema.Number,
  env: Schema.Record(Schema.String, Schema.NullOr(Schema.String))
})

/**
 * The settings a test runs with.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Settings extends Schema.Schema.Type<typeof Settings> {}

/**
 * The settings every test starts with: no timeout, no retries, one run,
 * property checks of 100 values, shrinking up to 100 times, of size 10, and
 * no environment variables but the process's.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export const defaults: Settings = {
  timeout: Duration.infinity,
  retries: 0,
  repeats: 1,
  runs: 100,
  shrinks: 100,
  size: 10,
  env: {}
}

/**
 * Settings that override others: {@link Settings} with every setting
 * optional, so a configuration or a run can send some of them to its
 * workers. Those left out keep their value.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export const Overrides = Settings.mapFields(Struct.map(Schema.optionalKey))

/**
 * Settings that override others.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Overrides extends Schema.Schema.Type<typeof Overrides> {}

/**
 * The settings of the test running: the {@link defaults}, with the overrides
 * of its run and what the aspects around it changed. A test reads them as it
 * runs.
 *
 * @stability unstable
 * @category references
 * @since 4.1.8
 */
export const CurrentSettings: Context.Reference<Settings> = Context.Reference<Settings>(
  "effect/testing/TestSettings/CurrentSettings",
  { defaultValue: () => defaults }
)

/**
 * Settings with `overrides` applied: each override replaces its setting, but
 * for `env`, whose variables are overridden one at a time.
 *
 * @stability unstable
 * @category combinators
 * @since 4.1.8
 */
export const override = (self: Settings, overrides: Overrides | undefined): Settings =>
  overrides === undefined
    ? self
    : { ...self, ...overrides, env: overrides.env === undefined ? self.env : { ...self.env, ...overrides.env } }

// The variables of a test's settings, as a provider: those set, and those
// unset (`null`), which hide the provider in place
interface EnvProvider {
  readonly provider: ConfigProvider.ConfigProvider
  readonly unset: ReadonlySet<string>
}
const envProviders = new WeakMap<Settings["env"], EnvProvider>()
const envProviderOf = (env: Settings["env"]): EnvProvider => {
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

/**
 * Provides a `ConfigProvider` that reads the environment variables of the
 * settings of the test reading them (`env`), then the `ConfigProvider` in
 * place where it is built, such as the process's variables. A variable set to
 * `null` is missing.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layerConfigProvider: Layer.Layer<never> = Layer.effect(
  ConfigProvider.ConfigProvider,
  Effect.map(
    Effect.service(ConfigProvider.ConfigProvider),
    (fallback) =>
      ConfigProvider.make((path) =>
        Effect.flatMap(Effect.service(CurrentSettings), (settings) => {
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
