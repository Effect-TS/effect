/**
 * A `TestLoader.Loader` that loads test files, and what they import, through
 * Vite's plugins and transforms. Modules Vite externalizes load natively, and
 * `effect` always does.
 *
 * **Details**
 *
 * {@link layer} starts a Vite server, without HTTP or watching, when a file
 * first needs it, and closes it with the run. Vite is an optional peer
 * dependency.
 *
 * **Example** (A project loaded with Vite)
 *
 * ```ts
 * import { TestViteLoader } from "@effect/test"
 * import { TestConfig } from "effect/testing"
 *
 * const vite = TestViteLoader.layer({ root: "apps/web" })
 *
 * export default TestConfig.make({
 *   projects: [{ name: "web", files: "apps/web/src/**\/*.etest.ts", loader: vite }]
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as TestLoader from "effect/testing/TestLoader"
import type * as Vite from "vite"

/**
 * Options of {@link layer}.
 *
 * **Details**
 *
 * - `root`: the root of the Vite project, where its configuration file is
 *   found. The current directory by default.
 * - `configFile`: the Vite configuration file, or `false` for none. Found in
 *   `root` by default.
 * - `config`: Vite configuration merged over the configuration file.
 *
 * @stability unstable
 * @category models
 * @since 4.1.8
 */
export interface Options {
  readonly root?: string | undefined
  readonly configFile?: string | false | undefined
  readonly config?: Vite.InlineConfig | undefined
}

const toAnswer = (
  specifier: string,
  result: Vite.FetchResult
): Effect.Effect<TestLoader.Answer, TestLoader.LoadError> => {
  if ("externalize" in result) return Effect.succeed(TestLoader.External.make({ url: result.externalize }))
  if ("code" in result && result.id !== undefined) {
    return Effect.succeed(TestLoader.Code.make({ url: result.id, code: result.code }))
  }
  return Effect.fail(
    new TestLoader.LoadError({ specifier, cause: new Error("Vite answered neither code nor a module to import") })
  )
}

/**
 * Provides a loader that loads test files with Vite, with a Vite dev server
 * that lives as long as the layer.
 *
 * @stability unstable
 * @category layers
 * @since 4.1.8
 */
export const layer = (options?: Options): Layer.Layer<TestLoader.Loader, TestLoader.LoadError> =>
  Layer.effect(TestLoader.Loader)(Effect.gen(function*() {
    const vite = yield* Effect.tryPromise({
      try: () => import("vite"),
      catch: (cause) => new TestLoader.LoadError({ specifier: "vite", cause })
    })
    const server = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          vite.createServer(vite.mergeConfig(options?.config ?? {}, {
            root: options?.root,
            configFile: options?.configFile,
            appType: "custom",
            clearScreen: false,
            server: { middlewareMode: true, hmr: false, ws: false, watch: null },
            ssr: { external: ["effect"] }
          })),
        catch: (cause) => new TestLoader.LoadError({ specifier: "vite", cause })
      }),
      (server) => Effect.promise(() => server.close())
    )
    const environment = server.environments.ssr
    return TestLoader.Loader.of({
      load: (specifier, importer) =>
        Effect.tryPromise({
          try: () => environment.fetchModule(specifier, importer),
          catch: (cause) => new TestLoader.LoadError({ specifier, cause })
        }).pipe(Effect.flatMap((result) => toAnswer(specifier, result)))
    })
  }))
