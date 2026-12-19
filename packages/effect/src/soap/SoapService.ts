/**
 * A group of SOAP operations sharing a SOAP version, namespace prefixes and
 * middleware, which `SoapClient.make` turns into a client.
 *
 * A service corresponds to a WSDL port: its operations are sent to one
 * endpoint with one SOAP version. The endpoint itself is given to the
 * transport, so the same service can be called on several hosts.
 *
 * @stability experimental
 * @since 4.2.1
 */
import { type Pipeable, pipeArguments } from "../Pipeable.ts"
import { hasProperty } from "../Predicate.ts"
import type * as Soap from "./Soap.ts"
import type * as SoapEnvelope from "./SoapEnvelope.ts"
import type * as SoapMiddleware from "./SoapMiddleware.ts"

const TypeId = "~effect/soap/SoapService"

/**
 * A group of operations sent with one SOAP version.
 *
 * **Details**
 *
 * `prefixes` maps namespace prefixes to namespace names. They are declared
 * once on each request's Envelope and used for the elements in those
 * namespaces, such as `{ o: "urn:example:orders" }`. Namespaces without a
 * prefix get generated ones.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface SoapService<out Ops extends Soap.Any, out M extends SoapMiddleware.AnyService = never>
  extends Pipeable
{
  readonly [TypeId]: typeof TypeId
  readonly name: string
  readonly version: SoapEnvelope.Version
  readonly prefixes: Readonly<Record<string, string>>
  readonly operations: ReadonlyArray<Ops>
  /** Middleware attached to the service, outermost first. */
  readonly middlewares: ReadonlyArray<SoapMiddleware.AnyService>
  /**
   * Returns a copy of this service with `operations` added. Middleware
   * already attached to the service applies to the added operations too.
   * Throws when an operation has the name of another, as each becomes a
   * client method of that name.
   */
  add<const Added extends ReadonlyArray<Soap.Any>>(
    ...operations: Added
  ): SoapService<Ops | Soap.AddMiddleware<Added[number], M>, M>
  /**
   * Attaches a middleware to every operation in the service. Service
   * middleware runs outside operation middleware; several service middleware
   * run in the order attached.
   */
  middleware<Added extends SoapMiddleware.AnyService>(
    middleware: Added
  ): SoapService<Soap.AddMiddleware<Ops, Added>, M | Added>
}

/**
 * Any service, with its operation types erased.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Any = SoapService<Soap.Any, any>

/**
 * Extracts the union of operations in a service.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Operations<S> = S extends SoapService<infer Ops, any> ? Ops : never

/**
 * Tests whether a value is a {@link SoapService}.
 *
 * @stability experimental
 * @category guards
 * @since 4.2.1
 */
export const isSoapService = (u: unknown): u is Any => hasProperty(u, TypeId)

const Proto = {
  [TypeId]: TypeId,
  pipe() {
    return pipeArguments(this, arguments)
  },
  add(this: Any, ...operations: ReadonlyArray<Soap.Any>) {
    const names = new Set(this.operations.map((operation) => operation.name))
    for (const operation of operations) {
      if (names.has(operation.name)) {
        throw new Error(`SoapService: ${this.name} already has an operation named ${operation.name}`)
      }
      names.add(operation.name)
    }
    return makeProto({ ...this, operations: [...this.operations, ...operations] })
  },
  middleware(this: Any, middleware: SoapMiddleware.AnyService) {
    return makeProto({ ...this, middlewares: [...this.middlewares, middleware] })
  }
}

const makeProto = (fields: Omit<Any, typeof TypeId | "pipe" | "add" | "middleware">): Any =>
  Object.assign(Object.create(Proto), fields)

/**
 * Creates an empty service. Add operations with `add`.
 *
 * **Details**
 *
 * `version` defaults to `"1.1"`, which most SOAP services use.
 *
 * **Example** (An orders service)
 *
 * ```ts import.meta.vitest
 * import { SoapService } from "effect/soap"
 *
 * const Orders = SoapService.make("Orders", { prefixes: { o: "urn:example:orders" } })
 *
 * Orders.version // => "1.1"
 * Orders.operations // => []
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const make = (
  name: string,
  options?: {
    readonly version?: SoapEnvelope.Version | undefined
    readonly prefixes?: Readonly<Record<string, string>> | undefined
  } | undefined
): SoapService<never> =>
  makeProto({
    name,
    version: options?.version ?? "1.1",
    prefixes: options?.prefixes ?? {},
    operations: [],
    middlewares: []
  }) as SoapService<never>
