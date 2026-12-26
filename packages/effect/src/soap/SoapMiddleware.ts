/**
 * SOAP client middleware provided as `Context.Service` implementations.
 *
 * Middleware sees each request before it is sent, with its header blocks,
 * body elements and HTTP headers, and each response with its decoded
 * envelope. Use it for WS-Security tokens, WS-Addressing headers, HTTP
 * authentication or logging. Provide implementations with `Layer.succeed` or
 * `Layer.effect`.
 *
 * @stability experimental
 * @since 4.2.1
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import type * as Xml from "../encoding/Xml.ts"
import type * as Types from "../Types.ts"
import type * as Soap from "./Soap.ts"
import type { SoapClientError } from "./SoapClientError.ts"
import type { SoapRequest, SoapResponse } from "./SoapTransport.ts"

const TypeId = "~effect/soap/SoapMiddleware"

/**
 * A middleware implementation.
 *
 * **Details**
 *
 * `call` receives the request and `next`, which sends it through the rest of
 * the chain and the transport. `understands` lists the response header
 * blocks the middleware processes, so that a response header marked
 * `mustUnderstand` with one of these names does not fail the call.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Implementation<E = never, R = never> {
  readonly call: (options: {
    readonly operation: Soap.Any
    readonly request: SoapRequest
    readonly next: (request: SoapRequest) => Effect.Effect<SoapResponse, SoapClientError | Types.unhandled>
  }) => Effect.Effect<SoapResponse, SoapClientError | Types.unhandled | E, R>
  readonly understands?: ReadonlyArray<Xml.QName> | undefined
}

/**
 * The class returned by {@link Service}: a `Context.Service` for an
 * {@link Implementation}, carrying the declared `error` and `requires` types.
 *
 * @stability experimental
 * @category services
 * @since 4.2.1
 */
export interface ServiceClass<Self, Key extends string, E, R> extends Context.Service<Self, Implementation<E, R>> {
  new(_: never): Context.ServiceClass.Shape<Key, Implementation<E, R>> & {
    readonly [TypeId]: { readonly error: E; readonly requires: R }
  }
  readonly [TypeId]: { readonly error: E; readonly requires: R }
  readonly key: Key
}

/**
 * Any middleware service class, with its error and requirement types erased.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export interface AnyService extends Context.Service<any, Implementation<any, any>> {
  readonly [TypeId]: { readonly error: any; readonly requires: any }
}

/**
 * Extracts the service identifier of a middleware, which is what
 * `SoapClient.make` requires.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Identifier<M> = M extends Context.Service<infer I, any> ? I : never

/**
 * Extracts the error type a middleware declared.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Error<M> = M extends { readonly [TypeId]: { readonly error: infer E } } ? E : never

/**
 * Extracts the services a middleware declared it requires per call.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Requires<M> = M extends { readonly [TypeId]: { readonly requires: infer R } } ? R : never

/**
 * Declares a middleware tag. `requires` are services the implementation needs
 * on every call, and `error` is what it can fail with; both show up on the
 * requirements and error type of every client method the middleware is
 * attached to.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const Service = <
  Self,
  Config extends {
    readonly requires?: any
    readonly error?: any
  } = {}
>(): <const Key extends string>(key: Key) => ServiceClass<
  Self,
  Key,
  Config extends { readonly error: infer E } ? E : never,
  Config extends { readonly requires: infer R } ? R : never
> =>
(key: string) => {
  function ServiceClass() {}
  Object.setPrototypeOf(ServiceClass, Object.getPrototypeOf(Context.Service<Self, any>(key)))
  return Object.assign(ServiceClass, { key, [TypeId]: TypeId }) as any
}

/**
 * Builds an {@link Implementation} that rewrites each request before it is
 * sent, such as adding a header block or an HTTP header.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const mapRequest = <E = never, R = never>(
  f: (request: SoapRequest, operation: Soap.Any) => Effect.Effect<SoapRequest, E, R>,
  options?: { readonly understands?: ReadonlyArray<Xml.QName> | undefined } | undefined
): Implementation<E, R> => ({
  call: ({ next, operation, request }) => Effect.flatMap(f(request, operation), next),
  understands: options?.understands
})
