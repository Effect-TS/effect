/**
 * Manages a Vite dev server as a scoped Effect service ({@link ViteServer}),
 * exposing the server and its named dev environments without coupling callers
 * to testing or any specific consumer.
 *
 * - {@link ViteServer}: the service, holding the live `ViteDevServer` and
 *   looking up named environments ({@link ViteServer | `environment`}).
 * - {@link layer}: starts a Vite dev server with the given inline config and
 *   closes it when the scope ends.
 * - {@link layerFromServer}: wraps an existing `ViteDevServer` you manage
 *   yourself.
 *
 * **Details**
 *
 * `vite` is an optional peer dependency, imported lazily when {@link make} or
 * {@link layer} runs. {@link layer} passes `config` straight to Vite's
 * `createServer`, so callers control middleware mode, HMR, file watching,
 * plugins, and environments.
 *
 * **Example** (Sharing a Vite dev server as a layer)
 *
 * ```ts
 * import { ViteServer, layer } from "@effect/testing/ViteServer"
 * import { Effect } from "effect"
 *
 * const program = Effect.gen(function*() {
 *   const vite = yield* ViteServer
 *   const ssr = yield* vite.environment("ssr")
 *   return ssr.name
 * }).pipe(
 *   Effect.provide(layer({
 *     appType: "custom",
 *     server: { middlewareMode: true, hmr: false, ws: false }
 *   }))
 * )
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import type * as Vite from "vite"

/**
 * Vite could not be imported, could not start, or does not have the requested
 * environment or capability.
 *
 * @stability unstable
 * @category errors
 * @since 4.3.0
 */
export class ViteError extends Schema.TaggedError<ViteError>("@effect/testing/ViteServer/ViteError")(
  "ViteError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect({ includeStack: true }))
  }
) {}

/**
 * A running Vite dev server and its dev environments.
 *
 * @stability unstable
 * @category services
 * @since 4.3.0
 */
export class ViteServer extends Context.Service<ViteServer, {
  readonly server: Vite.ViteDevServer
  readonly environment: (name: string) => Effect.Effect<Vite.DevEnvironment, ViteError>
}>()("@effect/testing/ViteServer") {}

/**
 * Wraps an existing `ViteDevServer` as a {@link ViteServer} service without
 * taking ownership of its lifecycle.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const fromServer = (server: Vite.ViteDevServer): ViteServer["Service"] =>
  ViteServer.of({
    server,
    environment: (name) => {
      const env = Object.hasOwn(server.environments, name) ? server.environments[name] : undefined
      if (env !== undefined) return Effect.succeed(env)
      return Effect.fail(
        new ViteError({
          message: `Vite has no environment named ${JSON.stringify(name)}, only ${
            Object.keys(server.environments).map((key) => JSON.stringify(key)).join(", ")
          }`
        })
      )
    }
  })

/**
 * Starts a Vite dev server with `config` and closes it when the scope ends.
 *
 * **Details**
 *
 * Dynamically imports `vite` and passes `config` directly to
 * `vite.createServer`. Fails with {@link ViteError} if `vite` cannot be
 * imported or the server fails to start.
 *
 * @stability unstable
 * @category constructors
 * @since 4.3.0
 */
export const make: (
  config?: Vite.InlineConfig | undefined
) => Effect.Effect<ViteServer["Service"], ViteError, Scope.Scope> = Effect.fnUntraced(function*(
  config?: Vite.InlineConfig | undefined
) {
  const vite = yield* Effect.tryPromise({
    try: () => import("vite"),
    catch: (cause) => new ViteError({ message: "Could not import vite", cause })
  })
  const server = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => vite.createServer(config),
      catch: (cause) => new ViteError({ message: "Vite could not start", cause })
    }),
    (server) => Effect.promise(() => server.close())
  )
  return fromServer(server)
})

/**
 * Provides a {@link ViteServer} started with `config` and closed when the
 * layer scope ends.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer = (
  config?: Vite.InlineConfig | undefined
): Layer.Layer<ViteServer, ViteError> => Layer.effect(ViteServer, make(config))

/**
 * Provides an existing `ViteDevServer` as a {@link ViteServer} without closing
 * it when the layer scope ends.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layerFromServer = (
  server: Vite.ViteDevServer
): Layer.Layer<ViteServer> => Layer.succeed(ViteServer, fromServer(server))
