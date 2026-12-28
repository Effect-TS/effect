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
 * @since 4.3.0
 */
import * as Context from "../Context.ts"
import * as Duration from "../Duration.ts"
import * as Schema from "../Schema.ts"
import * as Struct from "../Struct.ts"

/**
 * Controls what telemetry (traces, logs, and metrics) the runner captures and
 * keeps on each attempt and suite.
 *
 * **Details**
 *
 * - `"off"`: this run installs no capture for the test or suite. An enclosing
 *   run or a user-provided tracer or logger may still observe its work.
 * - `"on"`: every attempt is captured within the limits, and kept only when it
 *   failed; a suite is kept when it failed or a test beneath it failed.
 * - `"always"`: every attempt and suite is captured and kept.
 *
 * **Gotchas**
 *
 * While telemetry is on (`"on"` or `"always"`), a test can see it:
 *
 * - A test runs under a `body` span of the runner's tracer, so
 *   `Effect.currentSpan` succeeds and a span the test starts at the top has a
 *   parent.
 * - Spans of the runner's tracer carry live times, not those of a
 *   `TestClock`.
 * - A tracer provided through `layer` or `shared` is used as it is and gets
 *   no span of the runner as a parent; its spans are not captured. A tracer
 *   provided inside the body with `Effect.provide` gets the runner's span as
 *   a parent.
 * - At most 2,000 spans and 2,000 logs are kept per attempt, and 128 events
 *   per span, besides the exception events of a span that failed.
 *
 * A test that checks any of this runs with `telemetry: "off"`.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const TelemetryPolicy = Schema.Literals(["off", "on", "always"])

/**
 * Controls what telemetry the runner captures and keeps.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type TelemetryPolicy = typeof TelemetryPolicy.Type

/**
 * The settings a test runs with.
 *
 * **Details**
 *
 * - `timeout`: the longest each of these may take, in real time, 30 seconds
 *   by default; `Duration.infinity` bounds nothing. A single
 *   run of a test: its `beforeEach` hooks, its layers and its body together;
 *   its `afterEach` hooks, and releasing what the hooks acquired, then have
 *   as long again. The setup of a suite: building its `shared` layer and
 *   running its `beforeAll` hooks. Making a dynamic spec, and releasing
 *   what it acquired, have the timeout of the suite it is in. The cleanup of a suite: running its `afterAll` hooks and
 *   releasing what its setup acquired, its `shared` layer included. After a timeout the runner allows
 *   50 ms for interruption. If work remains it stops admitting tests in
 *   the file and retires its worker. In-process work may still continue.
 * - `retries`: how many more times a test runs after it fails.
 * - `repeats`: how many successful runs are required. Each repeat has its
 *   own retry allowance. A retry does not reset earlier successful repeats.
 *   A NaN count uses zero retries or one repeat.
 * - `runs`, `shrinks` and `size`: how many values a property check tries,
 *   how many times it shrinks a failing one, and how large the values it
 *   draws grow (`TestProperty.check`).
 * - `env`: environment variables the test reads through `Config`, over those
 *   of the process; `null` unsets one. Unlike the other settings, which a
 *   nearer one replaces, `env` is overridden one variable at a time.
 * - `seed`: the seed of the test's random generator (`TestRandom`); a new one
 *   for every run when `undefined`.
 * - `telemetry`: whether traces, logs, and metrics are captured and kept
 *   ({@link TelemetryPolicy}); `"on"` by default.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Settings = Schema.Struct({
  timeout: Schema.DurationFromString,
  retries: Schema.Number,
  repeats: Schema.Number,
  runs: Schema.Number,
  shrinks: Schema.Number,
  size: Schema.Number,
  env: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  seed: Schema.UndefinedOr(Schema.Number),
  telemetry: TelemetryPolicy
})

/**
 * The settings a test runs with.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export interface Settings extends Schema.Schema.Type<typeof Settings> {}

/**
 * The settings every test starts with: a timeout of 30 seconds, no retries,
 * one run, property checks of 100 values, shrinking up to 100 times, of size
 * 10, no environment variables but the process's, and a new seed for every
 * run.
 *
 * **Details**
 *
 * The timeout bounds the setup and the cleanup of a suite too
 * ({@link Settings}), so a suite that is slow to set up, such as one that
 * starts a container, names a longer one. A timeout of `Duration.infinity`,
 * on a run, a suite or a test, bounds nothing.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const defaults: Settings = {
  timeout: Duration.seconds(30),
  retries: 0,
  repeats: 1,
  runs: 100,
  shrinks: 100,
  size: 10,
  env: {},
  seed: undefined,
  telemetry: "on"
}

/**
 * Settings that override others: {@link Settings} with every setting
 * optional, so a configuration or a run can send some of them to its
 * workers. Those left out keep their value.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export const Overrides = Settings.mapFields(Struct.map(Schema.optionalKey))

/**
 * Settings that override others.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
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
 * @since 4.3.0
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
 * @since 4.3.0
 */
export const override = <S extends Overrides>(self: S, overrides: Overrides | undefined): S =>
  overrides === undefined ? self : {
    ...self,
    ...overrides,
    ...(self.env === undefined || overrides.env === undefined ? {} : { env: { ...self.env, ...overrides.env } })
  }
