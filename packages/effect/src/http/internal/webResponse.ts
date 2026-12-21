import * as Context from "../../Context.ts"
import type * as Scope from "../../Scope.ts"

/** @internal */
export const RequestScope = Context.Reference<Scope.Scope | undefined>("effect/http/HttpClient/RequestScope", {
  defaultValue: () => undefined
})

/** @internal */
export const FetchSignal = Symbol("effect/http/FetchSignal")

/**
 * Track completion by signal so the scope finalizer doesn't capture the response.
 * @internal
 */
export const completedFetches = new WeakSet<AbortSignal>()

/**
 * Returns the original Web `Response` of a fetch-backed client response.
 * Wrappers forward it to the response they wrap.
 *
 * @internal
 */
export const WebSourceSymbol = "~effect/http/HttpClientResponse/WebSource"

/**
 * @internal
 */
export interface WebSource {
  readonly [WebSourceSymbol]: () => globalThis.Response | undefined
}

/**
 * @internal
 */
export const getWebSource = (self: object): globalThis.Response | undefined =>
  (self as Partial<WebSource>)[WebSourceSymbol]?.()
