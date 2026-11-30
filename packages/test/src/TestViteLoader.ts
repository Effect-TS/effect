/**
 * A `TestLoader` that loads test files with Vite: they and what they import
 * go through Vite's plugins and transforms, as in a Vite app's server
 * rendering, and the modules Vite externalizes load natively.
 *
 * **Details**
 *
 * The loader starts a Vite dev server, without HTTP or watching, when a file
 * of the run first needs it, and closes it with the run. Each module a worker
 * needs is answered as Vite's module runner fetches it from its `ssr`
 * environment: `code` it evaluates, or a module to import natively.
 *
 * `effect` is always external, so test files share `effect` and
 * `effect/testing` with the worker that runs them. Other dependencies follow
 * Vite's `ssr.external` and `ssr.noExternal`.
 *
 * Vite is an optional peer dependency, imported when the loader starts.
 *
 * **Example** (A project loaded with Vite)
 *
 * ```ts
 * import { TestViteLoader } from "@effect/test"
 * import { TestConfig } from "effect/testing"
 *
 * export default TestConfig.make({
 *   projects: [
 *     { name: "web", files: "src/**\/*.etest.ts", loader: TestViteLoader.make({ root: "apps/web" }) }
 *   ]
 * })
 * ```
 *
 * @stability unstable
 * @since 4.1.8
 */
import * as Effect from "effect/Effect"
import * as TestLoader from "effect/testing/TestLoader"
import type * as Vite from "vite"

/**
 * Options of {@link make}.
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
 * A loader that loads test files with Vite.
 *
 * @stability unstable
 * @category constructors
 * @since 4.1.8
 */
export const make = (options?: Options): TestLoader.Loader =>
  TestLoader.make(Effect.gen(function*() {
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
    return {
      load: (specifier, importer) =>
        Effect.tryPromise({
          try: () => environment.fetchModule(specifier, importer),
          catch: (cause) => new TestLoader.LoadError({ specifier, cause })
        }).pipe(Effect.flatMap((result) => toAnswer(specifier, result)))
    }
  }))
