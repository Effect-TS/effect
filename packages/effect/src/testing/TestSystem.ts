/**
 * Environment variables for tests. A test sets ({@link putEnv}) and clears
 * ({@link clearEnv}) them for itself alone; other variables are those of its
 * settings (`TestSettings`, `Test.env`), then those of the process.
 *
 * **Example** (Setting a variable for one test)
 *
 * ```ts
 * import { Config } from "effect"
 * import { Test, TestSystem } from "effect/testing"
 *
 * const spec = Test.test("reads the port", function*() {
 *   yield* TestSystem.putEnv("PORT", "8080")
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

interface State {
  readonly env: Record<string, string>
  readonly cleared: Set<string>
  // The variables set, as a provider, built again when they change
  provider: ConfigProvider.ConfigProvider | undefined
}

// The variables of the settings of the test reading them, as a provider
const providers = new WeakMap<Record<string, string>, ConfigProvider.ConfigProvider>()
const providerOf = (env: Record<string, string>): ConfigProvider.ConfigProvider => {
  let provider = providers.get(env)
  if (provider === undefined) {
    provider = ConfigProvider.fromEnvRecord(env)
    providers.set(env, provider)
  }
  return provider
}

// The state of each test provider, by provider
const states = new WeakMap<ConfigProvider.ConfigProvider, State>()

/**
 * Creates a `ConfigProvider` for a test: the variables of `env`, and those a
 * test sets later ({@link putEnv}), win over those of its settings
 * (`TestSettings`), which win over the `ConfigProvider` in place. Variables
 * it clears ({@link clearEnv}) are missing.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const make = (options?: {
  readonly env?: Record<string, string> | undefined
}): Effect.Effect<ConfigProvider.ConfigProvider> =>
  Effect.gen(function*() {
    const fallback = yield* ConfigProvider.ConfigProvider
    const state: State = { env: { ...options?.env }, cleared: new Set(), provider: undefined }
    const provider = ConfigProvider.make((path) =>
      Effect.flatMap(
        Effect.suspend(() => (state.provider ??= ConfigProvider.fromEnvRecord(state.env)).load(path)),
        (node) =>
          node !== undefined || state.cleared.has(path.map(String).join("_"))
            ? Effect.succeed(node)
            : Effect.flatMap(
              Effect.service(TestSettings.CurrentSettings),
              (settings) => ConfigProvider.orElse(providerOf(settings.env), fallback).load(path)
            )
      )
    )
    states.set(provider, state)
    return provider
  })

/**
 * Provides a `ConfigProvider` for tests ({@link make}), with the variables of
 * `env` set.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layer = (options?: { readonly env?: Record<string, string> | undefined }): Layer.Layer<never> =>
  Layer.effect(ConfigProvider.ConfigProvider, make(options))

// Runs `f` with the state of the current provider, and dies when it is not
// one for tests
const withState = (name: string, f: (state: State) => void): Effect.Effect<void> =>
  Effect.withFiber((fiber) => {
    const state = states.get(fiber.getRef(ConfigProvider.ConfigProvider))
    return state === undefined
      ? Effect.die(new Error(`TestSystem.${name}: the current ConfigProvider is not a TestSystem`))
      : Effect.sync(() => {
        f(state)
        state.provider = undefined
      })
  })

/**
 * Sets an environment variable for the current test.
 *
 * **Details**
 *
 * It changes the current `ConfigProvider`, as `TestClock.adjust` changes the
 * current clock, and dies when it is not one for tests: when a spec provides
 * another.
 *
 * @stability unstable
 * @category accessors
 * @since 4.1.8
 */
export const putEnv = (name: string, value: string): Effect.Effect<void> =>
  withState("putEnv", (state) => {
    state.env[name] = value
    state.cleared.delete(name)
  })

/**
 * Clears an environment variable for the current test: `Config` reads it as
 * missing, whether the test set it or the process has it.
 *
 * @stability unstable
 * @category accessors
 * @since 4.1.8
 */
export const clearEnv = (name: string): Effect.Effect<void> =>
  withState("clearEnv", (state) => {
    delete state.env[name]
    state.cleared.add(name)
  })
