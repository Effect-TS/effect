/**
 * The settings a test runs with: its timeout, retries and repeats, and how
 * many values its property checks try. A run gives every test its defaults
 * (`TestExecutor.RunOptions`), and aspects such as `Test.timeout` change them
 * for the tests beneath; the setting nearest to a test wins.
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Context from "../Context.ts"
import * as Schema from "../Schema.ts"

/**
 * The settings a test runs with, as data, so a host can send a run's defaults
 * to its workers.
 *
 * **Details**
 *
 * - `timeout`: the longest a single run of a test may take, in real time.
 * - `retries`: how many more times a test runs after it fails.
 * - `repeats`: how many times in a row a test has to pass.
 * - `runs`, `shrinks` and `size`: how many values a property check tries,
 *   how many times it shrinks a failing one, and how large the values it
 *   draws grow (`TestProperty.check`).
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export const Settings = Schema.Struct({
  timeout: Schema.optional(Schema.DurationFromString),
  retries: Schema.optional(Schema.Number),
  repeats: Schema.optional(Schema.Number),
  runs: Schema.optional(Schema.Number),
  shrinks: Schema.optional(Schema.Number),
  size: Schema.optional(Schema.Number)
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
 * The settings of the test running: those of its run, with what the aspects
 * around it changed. A test reads them as it runs.
 *
 * @stability unstable
 * @category references
 * @since 4.1.8
 */
export const CurrentSettings: Context.Reference<Settings> = Context.Reference<Settings>(
  "effect/testing/TestSettings/CurrentSettings",
  { defaultValue: () => ({}) }
)
