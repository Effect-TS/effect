/**
 * The environment variables of tests. A test reads them through `Config`:
 * those of its settings first (`TestSettings`, the `env` option of a test
 * and its suites), then those of the process, and a variable set to `null`
 * is missing.
 *
 * **Example** (A variable for one test)
 *
 * ```ts
 * import { Config } from "effect"
 * import { Test } from "effect/testing"
 *
 * const spec = Test.test({ label: "reads the port", env: { PORT: "8080" } })(function*() {
 *   const port = yield* Config.Number("PORT")
 *   if (port !== 8080) throw new Error(`read ${port}`)
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as ConfigProvider from "../ConfigProvider.ts"
import * as Effect from "../Effect.ts"
import * as Layer from "../Layer.ts"
import * as TestSettings from "./TestSettings.ts"

/**
 * Provides a `ConfigProvider` that reads the environment variables of the
 * settings of the test reading them (`TestSettings`), then the
 * `ConfigProvider` in place where it is built, such as the process's
 * variables. A variable set to `null` is missing. `TestServices.layer`
 * includes it.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layer: Layer.Layer<never> = Layer.effect(
  ConfigProvider.ConfigProvider,
  Effect.map(
    Effect.service(ConfigProvider.ConfigProvider),
    (fallback) =>
      ConfigProvider.make((path) =>
        Effect.flatMap(Effect.service(TestSettings.CurrentSettings), ({ env }) => {
          // a variable set to `null` is missing, rather than read from `fallback`
          if (env[path.map(String).join("_")] === null) return Effect.undefined
          const set = Object.fromEntries(
            Object.entries(env).flatMap(([name, value]) => value === null ? [] : [[name, value] as const])
          )
          return Effect.flatMap(
            ConfigProvider.fromEnvRecord(set).load(path),
            (node) => node === undefined ? fallback.load(path) : Effect.succeed(node)
          )
        })
      )
  )
)
