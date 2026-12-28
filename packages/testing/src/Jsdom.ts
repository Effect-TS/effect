/**
 * The jsdom environment of `effect/testing` workers: {@link layer} makes a
 * jsdom window and installs its globals on the worker's `globalThis`, as
 * Vitest's `jsdom` environment does, so a test file sees `window` and
 * `document` when it is imported.
 *
 * **Details**
 *
 * Select `WorkerEntry.layer({ environment: "@effect/testing/environments/jsdom" })` for the default
 * options. To customize the window, export a configured layer from a
 * module and pass its URL as `environment`.
 *
 * The layer installs globals at worker startup and restores them on release.
 * Under `isolate` (the default) each file gets a fresh worker. Files run
 * in-process (`TestRpc.layerWorkersInProcess`) have no environment, as they
 * run in the host.
 *
 * Which globals, as in Vitest 5.1: every key of the window that `globalThis`
 * lacks; the keys a browser defines differently (the DOM's interfaces among
 * them) even when `globalThis` has them; and `window`, `self`, `top` and
 * `parent`, which are `globalThis`. The runtime's timers, `queueMicrotask`,
 * `performance`, `crypto`, `structuredClone`, `fetch`, `Response` and
 * `Headers` stay.
 *
 * `jsdom` is an optional peer dependency, imported when the layer is built.
 *
 * **Example** (A custom jsdom environment)
 *
 * ```ts
 * // environment.ts
 * import { layer } from "@effect/testing/Jsdom"
 *
 * export default layer({ url: "http://localhost:8080" })
 * ```
 *
 * @stability unstable
 * @since 4.3.0
 */
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as TestRpc from "effect/testing/runner/TestRpc"
import { createRequire } from "node:module"
import { populateGlobal } from "./internal/populateGlobal.ts"

// what this module uses of jsdom, which has no types of its own
interface JsdomModule {
  readonly JSDOM: new(html: string, options: Record<string, unknown>) => { readonly window: any }
  readonly VirtualConsole: new() => any
  readonly CookieJar: new() => unknown
}

/**
 * The jsdom environment: a `JSDOM` whose window's globals are installed when
 * the layer is built, as Vitest's `jsdom` environment does, so `WebSocket`
 * and `XMLHttpRequest` are jsdom's, and the runtime's `fetch`, `Response` and
 * `Headers` stay.
 *
 * **Details**
 *
 * Vitest's defaults: `html` `"<!DOCTYPE html>"`, `url`
 * `"http://localhost:3000"`, `contentType` `"text/html"`,
 * `pretendToBeVisual` `true`, `includeNodeLocations` `false`, `runScripts`
 * `"dangerously"`. `console: true` forwards the window's console to the
 * runtime's, `cookieJar: true` gives the window a `CookieJar`, and any other
 * option goes to `new JSDOM` as it is.
 *
 * As in Vitest:
 *
 * - `jsdom` is the `JSDOM` instance;
 * - `Request` and `URL` are the runtime's, extended to take jsdom's `Blob`
 *   and `FormData` (a `Request` body, `URL.createObjectURL`);
 * - `addEventListener` takes the runtime's `AbortSignal` in its options;
 * - an error the window reports (an `error` event with an error) and that no
 *   listener of the window's `error` event handles fails the file through
 *   the worker channel. Outside a packaged worker it is rethrown as an
 *   uncaught error.
 *
 * The window is closed when the layer is released.
 *
 * @stability unstable
 * @category layers
 * @since 4.3.0
 */
export const layer = (options: {
  readonly html?: string | undefined
  readonly url?: string | undefined
  readonly userAgent?: string | undefined
  readonly contentType?: string | undefined
  readonly pretendToBeVisual?: boolean | undefined
  readonly includeNodeLocations?: boolean | undefined
  readonly runScripts?: "dangerously" | "outside-only" | undefined
  readonly resources?: unknown
  readonly console?: boolean | undefined
  readonly cookieJar?: boolean | undefined
  readonly [option: string]: unknown
} = {}): Layer.Layer<never> =>
  Layer.effectDiscard(Effect.acquireRelease(
    Effect.flatMap(TestRpc.EnvironmentFailure, (fatal) =>
      Effect.promise(async () => {
        // the runtime's, which the compatible classes below extend
        const runtime = {
          File: globalThis.File,
          FormData: globalThis.FormData,
          Blob: globalThis.Blob,
          Request: globalThis.Request
        }
        const module = (await import("jsdom" as string)) as JsdomModule
        const {
          console = false,
          contentType = "text/html",
          cookieJar = false,
          html = "<!DOCTYPE html>",
          includeNodeLocations = false,
          pretendToBeVisual = true,
          resources,
          runScripts = "dangerously",
          url = "http://localhost:3000",
          userAgent,
          ...rest
        } = options
        let virtualConsole: any
        if (console && globalThis.console) {
          virtualConsole = new module.VirtualConsole()
          virtualConsole.forwardTo(globalThis.console)
        }
        const dom = new module.JSDOM(html, {
          pretendToBeVisual,
          runScripts,
          url,
          virtualConsole,
          cookieJar: cookieJar ? new module.CookieJar() : undefined,
          includeNodeLocations,
          contentType,
          resources: userAgent === undefined ? resources : {
            ...(typeof resources === "object" && resources !== null ? resources : {}),
            userAgent
          },
          ...rest
        })
        let restore: (() => void) | undefined
        try {
          // jsdom 30 exposes neither live registrations nor synchronous Blob
          // bytes through the DOM. Keep both internal reads behind its IDL bindings.
          const { implForWrapper } = createRequire(import.meta.url)("jsdom/lib/generated/idl/utils.js")
          patchAddEventListener(dom.window)
          throwWindowErrors(dom.window, implForWrapper(dom.window), fatal)
          restore = populateGlobal(globalThis, dom.window, [], [
            "jsdom",
            "Request",
            "URL"
          ])
          const compat = makeCompat(dom.window, runtime, implForWrapper)
          const global = globalThis as any
          global.jsdom = dom
          global.Request = compatRequest(compat, runtime.Request)
          global.URL = compatUrl(compat)
          return { dom, restore }
        } catch (cause) {
          restore?.()
          dom.window.close()
          throw cause
        }
      })),
    ({ dom, restore }) =>
      Effect.sync(() => {
        try {
          dom.window.close()
        } finally {
          restore()
        }
      })
  ))

// Capture first so a once listener still counts for its own dispatch.
// jsdom owns deduplication, capture matching, removal and signal cleanup.
const throwWindowErrors = (window: any, impl: any, fatal: Deferred.Deferred<never> | undefined): void => {
  window.addEventListener("error", (event: any) => {
    if (event.error == null || event.defaultPrevented || impl._eventListeners.error.length > 1) return
    event.preventDefault()
    const error = event.error
    if (fatal !== undefined) Deferred.doneUnsafe(fatal, Effect.die(error))
    else {
      queueMicrotask(() => {
        throw error
      })
    }
  }, true)
}

// jsdom's `EventTarget` takes only jsdom's `AbortSignal`, but `AbortSignal` is
// the runtime's (`fetch` needs it): a signal of the runtime is followed by
// one of jsdom
const patchAddEventListener = (window: any): void => {
  const controllers = new WeakMap<AbortSignal, any>()
  const JsdomAbortSignal = window.AbortSignal
  const JsdomAbortController = window.AbortController
  const original = window.EventTarget.prototype.addEventListener
  const follow = (signal: AbortSignal) => {
    let controller = controllers.get(signal)
    if (controller === undefined) {
      const created = new JsdomAbortController()
      if (signal.aborted) created.abort(signal.reason)
      else signal.addEventListener("abort", () => created.abort(signal.reason), { once: true })
      controllers.set(signal, created)
      controller = created
    }
    return controller
  }
  window.EventTarget.prototype.addEventListener = function(type: string, callback: unknown, options: any) {
    if (typeof options === "object" && options?.signal != null && !(options.signal instanceof JsdomAbortSignal)) {
      const { signal, ...other } = options
      return original.call(this, type, callback, { ...other, signal: follow(signal).signal })
    }
    return original.call(this, type, callback, options)
  }
}

interface Compat {
  readonly window: any
  readonly formData: (formData: any) => FormData
  readonly blob: (blob: any) => Blob
}

const makeCompat = (
  window: any,
  runtime: { readonly File: typeof File; readonly FormData: typeof FormData; readonly Blob: typeof Blob },
  implForWrapper: (value: unknown) => any
): Compat => {
  const blob = (value: any): Blob => {
    const impl = implForWrapper(value)
    if (!impl) throw new TypeError("Cannot read the bytes of a jsdom Blob")
    // Append a native File directly. Rewrapping a Blob in FormData would
    // consult the substituted global File and can lose its name and bytes.
    return value instanceof window.File
      ? new runtime.File([impl._bytes], value.name, { type: value.type, lastModified: value.lastModified })
      : new runtime.Blob([impl._bytes], { type: value.type })
  }
  return {
    window,
    blob,
    formData: (value: any) => {
      const formData = new runtime.FormData()
      value.forEach((entry: unknown, key: string) => {
        if (entry instanceof window.Blob) formData.append(key, blob(entry))
        else formData.append(key, entry as string)
      })
      return formData
    }
  }
}

// The runtime's `Request`, taking a body that is a jsdom `Blob` or `FormData`
const compatRequest = (compat: Compat, RuntimeRequest: typeof Request): typeof Request =>
  class Request extends RuntimeRequest {
    constructor(...args: ConstructorParameters<typeof RuntimeRequest>) {
      const [input, init] = args
      if (init?.body != null) {
        const body = init.body instanceof compat.window.Blob
          ? compat.blob(init.body)
          : init.body instanceof compat.window.FormData
          ? compat.formData(init.body)
          : init.body
        super(input, { ...init, body })
      } else {
        super(...args)
      }
    }
    static override [Symbol.hasInstance](instance: unknown) {
      return instance instanceof RuntimeRequest
    }
  }

// The runtime's `URL`, whose `createObjectURL` takes a jsdom `Blob`
const compatUrl = (compat: Compat): typeof URL => {
  const RuntimeURL = URL
  return class URL extends RuntimeURL {
    static override createObjectURL(blob: Blob) {
      return RuntimeURL.createObjectURL(blob instanceof compat.window.Blob ? compat.blob(blob) : blob)
    }
    static override [Symbol.hasInstance](instance: unknown) {
      return instance instanceof RuntimeURL
    }
  }
}
