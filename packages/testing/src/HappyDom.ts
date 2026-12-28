/**
 * The happy-dom environment of `effect/testing` workers: {@link layer} makes
 * a happy-dom window and installs its globals on the worker's `globalThis`, as
 * Vitest's `happy-dom` environment does, so a test file sees `window` and
 * `document` when it is imported.
 *
 * **Details**
 *
 * Select `WorkerEntry.layer({ environment: "@effect/testing/environments/happy-dom" })` for the default
 * options. To customize the window, export a configured layer from a
 * module and pass its URL as `environment`.
 *
 * The layer installs globals at worker startup and restores them on release.
 * Under `isolate` (the default) each file gets a fresh worker. Files run
 * in-process (`TestRpc.layerWorkersInProcess`) have no environment, as they
 * run in the host.
 *
 * Which globals, as in Vitest 5.1: every key of the window that `globalThis`
 * lacks; the keys a browser defines differently (the DOM's interfaces and the
 * fetch API among them) even when `globalThis` has them; and `window`,
 * `self`, `top` and `parent`, which are `globalThis`. The runtime's timers,
 * `queueMicrotask`, `performance`, `crypto` and `structuredClone` stay.
 *
 * `happy-dom` is an optional peer dependency, imported when the layer is
 * built.
 *
 * **Example** (A custom happy-dom environment)
 *
 * ```ts
 * // environment.ts
 * import { layer } from "@effect/testing/HappyDom"
 *
 * export default layer({ url: "http://localhost:8080" })
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as HappyDomModule from "happy-dom"
import { HAPPY_DOM_KEYS, populateGlobal } from "./internal/populateGlobal.ts"

/**
 * The options of a happy-dom window (Vitest's `environmentOptions.happyDOM`).
 *
 * **Details**
 *
 * `url` defaults to `http://localhost:3000`. As in Vitest, the window's
 * console is the runtime's, and `settings.disableErrorCapturing` is always
 * on, so an error thrown by a listener or a script is not caught by the
 * window.
 *
 * @stability unstable
 * @category models
 * @since 4.3.0
 */
export type Options = NonNullable<ConstructorParameters<typeof HappyDomModule.GlobalWindow>[0]>

/**
 * The happy-dom environment: a `GlobalWindow` whose globals are installed
 * when the layer is built, as Vitest's `happy-dom` environment does, so
 * `fetch`, `Request`, `Response`, `Headers`, `URL`, `AbortController`,
 * `WebSocket` and `XMLHttpRequest` are happy-dom's. The window is closed, its
 * pending tasks aborted, when the layer is released.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer = (options: Options = {}): Layer.Layer<never> =>
  Layer.effectDiscard(Effect.acquireRelease(
    Effect.promise(async () => {
      const { GlobalWindow } = await import("happy-dom")
      const window = new GlobalWindow({
        ...options,
        console: globalThis.console,
        url: options.url ?? "http://localhost:3000",
        settings: { ...options.settings, disableErrorCapturing: true }
      })
      try {
        return { window, restore: populateGlobal(globalThis, window, HAPPY_DOM_KEYS) }
      } catch (cause) {
        await window.close()
        throw cause
      }
    }),
    ({ restore, window }) =>
      Effect.promise(async () => {
        try {
          await window.happyDOM.abort()
        } finally {
          try {
            await window.close()
          } finally {
            restore()
          }
        }
      })
  ))
