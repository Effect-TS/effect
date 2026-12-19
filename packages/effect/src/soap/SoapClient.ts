/**
 * Typed SOAP clients built from a `SoapService`.
 *
 * Each operation becomes a method that encodes its input as the SOAP Body,
 * sends it through the service's middleware and the `SoapTransport`, and
 * decodes the response Body. A fault the operation declares fails the call
 * with its decoded detail; anything else that goes wrong fails with a
 * `SoapClientError`.
 *
 * @stability experimental
 * @since 4.2.1
 */
import * as Context from "../Context.ts"
import * as Effect from "../Effect.ts"
import type * as Xml from "../encoding/Xml.ts"
import * as Headers from "../http/Headers.ts"
import * as Result from "../Result.ts"
import type * as Schema from "../Schema.ts"
import * as XmlSchema from "./internal/xmlSchema.ts"
import type * as Soap from "./Soap.ts"
import * as SoapClientError from "./SoapClientError.ts"
import * as SoapEnvelope from "./SoapEnvelope.ts"
import type * as SoapMiddleware from "./SoapMiddleware.ts"
import type * as SoapService from "./SoapService.ts"
import { type SoapRequest, type SoapResponse, SoapTransport } from "./SoapTransport.ts"

/**
 * The client method for an operation.
 *
 * **Details**
 *
 * `options.headers` sends the operation's header blocks; each is optional.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Method<Op extends Soap.Any> {
  (
    input: Soap.Input<Op>,
    options?: { readonly headers?: Soap.Headers<Op> | undefined } | undefined
  ): Effect.Effect<Soap.Output<Op>, Soap.Error<Op>, Soap.Services<Op>>
}

/**
 * A client with one method per operation, keyed by operation name.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export type SoapClient<Ops extends Soap.Any> = {
  readonly [Op in Ops as Op["name"]]: Method<Op>
}

/**
 * The client type of a service.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type FromService<S> = SoapClient<SoapService.Operations<S>>

const qnameKey = (name: Xml.QName): string => `{${name.namespace}}${name.localName}`

// `SoapEnvelope.mustUnderstand` and `SoapEnvelope.fault`, which see a response
// first, reject one with elements that have no resolved names
const nameOf = (element: Xml.Element): Xml.QName =>
  ({ namespace: element.namespace, localName: element.localName }) as Xml.QName

const requireElementName = (schema: Schema.Top, what: string): Xml.QName => {
  const name = XmlSchema.elementName(schema)
  if (name === undefined) throw new Error(`SoapClient: ${what} has no Soap.element annotation`)
  return name
}

const isVoid = (schema: Schema.Top): boolean => schema.ast._tag === "Void"

const describe = (error: unknown): string =>
  typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error)

/**
 * Makes a client for every operation in `service`.
 *
 * **Details**
 *
 * - Requests declare the service's `prefixes` on the Envelope, so body and
 *   header elements in those namespaces use them.
 * - A response with header blocks marked `mustUnderstand` that no attached
 *   middleware `understands` fails with a `MustUnderstandError`.
 * - A fault whose detail element matches a declared fault fails with the
 *   decoded detail. Other faults, and faults whose detail the declared Schema
 *   rejects, fail with a `FaultError`.
 * - A response Body whose element is not the operation's `output` element
 *   fails with a `DecodeError`.
 *
 * **Gotchas**
 *
 * An operation whose input, output, fault or header Schema has no
 * `Soap.element` annotation, a service whose `prefixes` cannot be declared on
 * the Envelope, and an action that cannot be sent, such as a SOAP 1.2 action
 * that is not an absolute URI, throw when the client is made.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const make = <Ops extends Soap.Any>(
  service: SoapService.SoapService<Ops, any>
): Effect.Effect<
  SoapClient<Ops>,
  never,
  SoapTransport | SoapMiddleware.Identifier<Soap.Middleware<Ops>>
> =>
  Effect.gen(function*() {
    const transport = yield* SoapTransport
    const context = yield* Effect.context<never>()
    const methods: Record<string, unknown> = {}
    for (const operation of service.operations) {
      // Runtime tags erase middleware types; `make` requires all their identifiers
      const chain = [...service.middlewares, ...operation.middlewares].map((tag) =>
        Context.getUnsafe(context, tag) as SoapMiddleware.Implementation<any, any>
      )
      methods[operation.name] = makeMethod(service, operation, chain, transport.send)
    }
    return methods as SoapClient<Ops>
  })

const makeMethod = (
  service: SoapService.Any,
  operation: Soap.Any,
  chain: ReadonlyArray<SoapMiddleware.Implementation<any, any>>,
  send: SoapTransport["Service"]["send"]
) => {
  // Invalid prefixes and actions throw now rather than on every call
  SoapEnvelope.encode({ version: service.version, namespaces: service.prefixes, body: [] })
  SoapEnvelope.httpHeaders(service.version, operation.action)
  // Requests declare the service prefixes on the Envelope
  const encodeOptions = { prefixes: service.prefixes, declared: service.prefixes }
  requireElementName(operation.input, `the input of ${operation.name}`)
  const encodeInput = XmlSchema.encode(operation.input, encodeOptions)
  const output = isVoid(operation.output) ? undefined : {
    name: requireElementName(operation.output, `the output of ${operation.name}`),
    decode: XmlSchema.decode(operation.output)
  }
  // Fault Schemas are erased here; their services are tracked by the method type
  const faults = new Map<string, (element: Xml.Element) => Effect.Effect<unknown, Schema.SchemaError, any>>()
  for (const fault of operation.faults) {
    faults.set(qnameKey(requireElementName(fault, `a fault of ${operation.name}`)), XmlSchema.decode(fault))
  }
  const headers = Object.entries(operation.headers as Record<string, Schema.Top>).map(([key, schema]) => {
    requireElementName(schema, `the header ${key} of ${operation.name}`)
    return [key, XmlSchema.encode(schema, encodeOptions)] as const
  })
  const understood = chain.flatMap((middleware) => middleware.understands ?? [])

  const fail = (reason: SoapClientError.Reason) =>
    Effect.fail(new SoapClientError.SoapClientError({ operation: operation.name, reason }))

  const transport = (request: SoapRequest): Effect.Effect<SoapResponse, SoapClientError.SoapClientError> =>
    Effect.catch(send(request), fail)

  // Middleware errors and requirements are tracked by the method type
  type Next = (request: SoapRequest) => Effect.Effect<SoapResponse, SoapClientError.SoapClientError>
  const run = chain.reduceRight<Next>(
    (next, middleware) => (request) => middleware.call({ operation, request, next }) as ReturnType<Next>,
    transport
  )

  const encodeError = (what: string) => (cause: Schema.SchemaError) =>
    fail(new SoapClientError.EncodeError({ description: `${what}: ${cause.message}`, cause }))

  const decodeError = (status: number, what: string) => (cause: unknown) =>
    fail(new SoapClientError.DecodeError({ description: `${what}: ${describe(cause)}`, status, cause }))

  return Effect.fnUntraced(function*(
    input: unknown,
    options?: { readonly headers?: Readonly<Record<string, unknown>> | undefined } | undefined
  ) {
    const body = yield* encodeInput(input).pipe(Effect.catch(encodeError("input")))
    const header: Array<Xml.Element> = []
    for (const [key, encode] of headers) {
      const value = options?.headers?.[key]
      if (value !== undefined) header.push(yield* encode(value).pipe(Effect.catch(encodeError(`header ${key}`))))
    }
    const response: SoapResponse = yield* run({
      version: service.version,
      action: operation.action,
      header,
      body: [body],
      namespaces: service.prefixes,
      headers: Headers.empty
    })
    const envelope = response.envelope
    if (envelope === undefined) {
      if (output === undefined) return undefined
      return yield* fail(
        new SoapClientError.DecodeError({ description: "the response has no SOAP envelope", status: response.status })
      )
    }
    const notUnderstood = SoapEnvelope.mustUnderstand(envelope, understood)
    if (notUnderstood.length > 0) {
      return yield* fail(
        new SoapClientError.MustUnderstandError({
          headers: notUnderstood.map(nameOf)
        })
      )
    }
    const fault = yield* SoapEnvelope.fault(envelope).pipe(
      Effect.catch(decodeError(response.status, "invalid fault"))
    )
    if (fault !== undefined) {
      for (const detail of fault.detail) {
        const decode = faults.get(qnameKey(nameOf(detail)))
        if (decode !== undefined) {
          // A detail its Schema rejects leaves the untyped FaultError below
          const decoded = yield* Effect.result(decode(detail))
          if (Result.isSuccess(decoded)) return yield* Effect.fail(decoded.success)
        }
      }
      return yield* fail(
        new SoapClientError.FaultError({
          version: fault.version,
          kind: fault.kind,
          code: fault.code,
          subcodes: fault.subcodes,
          reason: fault.reason,
          node: fault.node,
          role: fault.role,
          detail: fault.detail,
          status: response.status
        })
      )
    }
    if (output === undefined) return undefined
    const element = envelope.body[0]
    if (element === undefined || envelope.body.length > 1 || qnameKey(nameOf(element)) !== qnameKey(output.name)) {
      return yield* fail(
        new SoapClientError.DecodeError({
          description: `expected the response body to be ${qnameKey(output.name)}, got ${
            envelope.body.map((element) => qnameKey(nameOf(element))).join(", ") || "nothing"
          }`,
          status: response.status
        })
      )
    }
    return yield* output.decode(element).pipe(Effect.catch(decodeError(response.status, "response body")))
  }) as unknown as Method<Soap.Any>
}
