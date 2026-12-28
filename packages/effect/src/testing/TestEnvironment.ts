/**
 * The environment variables of tests. A test reads them through `Config`:
 * those of its settings first (`TestSettings`, the `env` option of a test
 * and its suites), then those of the process, and a variable set to `null`
 * is missing. What a suite runs once, such as its `shared` layer, reads those
 * of the suite and of the suites above it.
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
 * @since 4.3.0
 */
import * as ConfigProvider from "../ConfigProvider.ts"
import * as Effect from "../Effect.ts"
import * as Layer from "../Layer.ts"
import * as TestSettings from "./TestSettings.ts"

/**
 * Creates a `ConfigProvider` that reads the environment variables of the
 * settings of whatever reads them (`TestSettings.CurrentSettings`), then the
 * `ConfigProvider` in place where it is created, such as the process's
 * variables. An empty string overrides the fallback. A variable set to `null` is missing.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make: Effect.Effect<ConfigProvider.ConfigProvider> = Effect.map(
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
          ConfigProvider.fromEnvRecord(set, { preserveEmptyStrings: true }).load(path),
          (node) => {
            if (node === undefined) return fallback.load(path)
            if (node._tag === "Value") return Effect.succeed(node)
            // Config.Record and arrays discover children at the parent path.
            // Keep fallback siblings visible when only one variable is overridden.
            return Effect.map(fallback.load(path), (base) => {
              const value = node.value ?? base?.value
              if (node._tag === "Array") {
                return ConfigProvider.makeArray(
                  base?._tag === "Array" ? Math.max(node.length, base.length) : node.length,
                  value
                )
              }
              const keys = new Set(node.keys)
              if (base?._tag === "Record") {
                for (const key of base.keys) {
                  if (env[[...path, key].join("_")] !== null) keys.add(key)
                }
              }
              return ConfigProvider.makeRecord(keys, value)
            })
          }
        )
      })
    )
)

/**
 * Provides the `ConfigProvider` of {@link make}, which reads the environment
 * variables of the settings of the test reading them. `TestServices.layer`
 * includes it.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer: Layer.Layer<never> = Layer.effect(ConfigProvider.ConfigProvider, make)
