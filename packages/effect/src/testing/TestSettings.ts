/**
 * The settings a test runs with: its timeout, retries and repeats, how many
 * values its property checks try, and its environment variables. Every test
 * starts with {@link defaults}, overridden by its run
 * (`TestExecutor.RunOptions`) and then by those of the suites and the test it
 * is in (the options of `Test.test` and `Test.suite`), the nearest winning.
 * They are part of the tree a test is discovered in, and a test reads its
 * settings as {@link CurrentSettings}.
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Context from "../Context.ts"
import * as Duration from "../Duration.ts"
import * as Schema from "../Schema.ts"
import * as Struct from "../Struct.ts"

/**
 * The settings a test runs with.
 *
 * **Details**
 *
 * - `timeout`: the longest each of these may take, in real time. A single
 *   run of a test: its `beforeEach` hooks, its layers and its body together;
 *   its `afterEach` hooks, and releasing what the hooks acquired, then have
 *   as long again. The setup of a suite: building its `shared` layer and
 *   running its `beforeAll` hooks. Making a dynamic spec, and releasing
 *   what it acquired, have the timeout of the suite it is in. The cleanup of a suite: running its `afterAll` hooks and
 *   releasing what its setup acquired, its `shared` layer included. What
 *   is still releasing when a timeout ends goes on in the background.
 * - `retries`: how many more times a test runs after it fails.
 * - `repeats`: how many times in a row a test has to pass.
 * - `runs`, `shrinks` and `size`: how many values a property check tries,
 *   how many times it shrinks a failing one, and how large the values it
 *   draws grow (`TestProperty.check`).
 * - `env`: environment variables the test reads through `Config`, over those
 *   of the process; `null` unsets one. Unlike the other settings, which a
 *   nearer one replaces, `env` is overridden one variable at a time.
 * - `seed`: the seed of the test's random generator (`TestRandom`); a new one
 *   for every run when `undefined`.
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
  env: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  seed: Schema.UndefinedOr(Schema.Number)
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
 * property checks of 100 values, shrinking up to 100 times, of size 10, no
 * environment variables but the process's, and a new seed
 * for every run.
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
  env: {},
  seed: undefined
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
 * of its run and then those of the suites and the test it is in (`Test.Config`).
 * A test reads them as it runs, and can change them for a step with
 * `Effect.updateService`.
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
 * Settings, or overrides, with `overrides` applied: each override replaces its
 * setting, but for `env`, whose variables are overridden one at a time.
 *
 * @stability unstable
 * @category combinators
 * @since 4.1.8
 */
export const override = <S extends Overrides>(self: S, overrides: Overrides | undefined): S =>
  overrides === undefined ? self : {
    ...self,
    ...overrides,
    ...(self.env === undefined || overrides.env === undefined ? {} : { env: { ...self.env, ...overrides.env } })
  }
