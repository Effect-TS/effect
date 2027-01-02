import { assert, describe, it } from "@effect/vitest"
import { Duration, Effect, Exit, Layer, Redacted, Schema } from "effect"
import { HttpBody, HttpClient, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { Soap, SoapClient, SoapEnvelope, SoapMiddleware, SoapService, SoapTransport, WsSecurity } from "effect/soap"

const soap11 = "http://schemas.xmlsoap.org/soap/envelope/"
const orders = "urn:example:orders"

interface Sent {
  readonly request: HttpClientRequest.HttpClientRequest
  readonly body: string
}

// An HTTP transport whose server answers every request with `respond`, and
// records what was sent
const transport = (respond: (sent: Sent) => Response) => {
  const sent: Array<Sent> = []
  const layer = SoapTransport.layerHttp({ url: "https://example.test/soap" }).pipe(
    Layer.provide(Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          const body = request.body instanceof HttpBody.Uint8Array ? new TextDecoder().decode(request.body.body) : ""
          const entry = { request, body }
          sent.push(entry)
          return HttpClientResponse.fromWeb(request, respond(entry))
        })
      )
    ))
  )
  return { sent, layer }
}

const xml = (body: string, status = 200, contentType = "text/xml; charset=utf-8") =>
  new Response(body, { status, headers: { "content-type": contentType } })

const envelope11 = (body: string, header = "") =>
  `<env:Envelope xmlns:env="${soap11}"><env:Header>${header}</env:Header><env:Body>${body}</env:Body></env:Envelope>`

const LookupOrder = Soap.operation("lookupOrder", {
  input: Schema.Struct({ customer: Schema.String, orderNumber: Schema.String }).pipe(
    Soap.element(orders, "lookupOrder")
  ),
  output: Schema.Struct({
    customer: Schema.String,
    orderNumber: Schema.String,
    orderDate: Schema.String,
    shipped: Schema.Boolean,
    name: Schema.optional(Schema.String),
    address: Schema.optional(Schema.String)
  }).pipe(Soap.element(orders, "lookupOrderResponse"))
})

const OrderLookup = SoapService.make("OrderLookup", { prefixes: { tns: orders } }).add(LookupOrder)

const lookupSuccess = envelope11(
  `<ns2:lookupOrderResponse xmlns:ns2="${orders}"><ns2:customer>C7</ns2:customer><ns2:orderNumber>100</ns2:orderNumber>` +
    `<ns2:orderDate>2026-11-12+01:00</ns2:orderDate><ns2:shipped>true</ns2:shipped><ns2:name>John Doe</ns2:name>` +
    `<ns2:address>123 Main St, Anytown, UK</ns2:address></ns2:lookupOrderResponse>`
)

class ValidationFault extends Schema.TaggedClass<ValidationFault>()("ValidationFault", {
  ValidationError: Schema.Array(Schema.Struct({
    Message: Schema.optional(Schema.String),
    DetailMessage: Schema.optional(Schema.String),
    Path: Schema.optional(Schema.String)
  }))
}) {}

const ValidationFaultXml = ValidationFault.pipe(Soap.element(orders, "ValidationFault"))

const CommonHeader = Schema.Struct({
  IncludeDetails: Schema.optional(Schema.Boolean)
}).pipe(Soap.element(orders, "RequestHeader"))

const GetOrders = Soap.operation("GetOrders", {
  input: Schema.Struct({ Paging: Schema.optional(Schema.Struct({ Page: Schema.Number })) }).pipe(
    Soap.element(orders, "GetOrdersRequest")
  ),
  output: Schema.Struct({ Results: Schema.Struct({ TotalResults: Schema.Number }) }).pipe(
    Soap.element(orders, "GetOrdersResponse")
  ),
  faults: [ValidationFaultXml],
  headers: { common: CommonHeader }
})

class OrdersAuth extends SoapMiddleware.Service<OrdersAuth>()("test/OrdersAuth") {}

const OrdersService = SoapService.make("Orders", { prefixes: { o: orders } }).add(GetOrders).middleware(OrdersAuth)

const OrdersAuthLive = Layer.effect(
  OrdersAuth,
  WsSecurity.usernameToken({ username: "alice", password: Redacted.make("secret") })
)

const sentEnvelope = (sent: Sent) => SoapEnvelope.decodeString(sent.body)

const contentType = (sent: Sent): string =>
  sent.request.body instanceof HttpBody.Uint8Array ? sent.request.body.contentType : ""

describe("SoapClient", () => {
  it.effect("sends a SOAP 1.1 request and decodes the response body", () =>
    Effect.gen(function*() {
      const { layer, sent } = transport(() => xml(lookupSuccess))
      const client = yield* SoapClient.make(OrderLookup).pipe(Effect.provide(layer))
      const result = yield* client.lookupOrder({ customer: "C7", orderNumber: "100" })
      assert.deepStrictEqual(result, {
        customer: "C7",
        orderNumber: "100",
        orderDate: "2026-11-12+01:00",
        shipped: true,
        name: "John Doe",
        address: "123 Main St, Anytown, UK"
      })
      const [request] = sent
      assert.strictEqual(request.request.method, "POST")
      assert.strictEqual(request.request.headers["soapaction"], "\"\"")
      assert.strictEqual(contentType(request), "text/xml; charset=utf-8")
      const decoded = yield* sentEnvelope(request)
      assert.strictEqual(decoded.version, "1.1")
      const [body] = decoded.body
      assert.deepStrictEqual([body.namespace, body.localName, body.name], [orders, "lookupOrder", "tns:lookupOrder"])
      assert.deepStrictEqual(
        body.children.map((child) =>
          typeof child === "string" ? child : [child.namespace, child.localName, child.children]
        ),
        [[orders, "customer", ["C7"]], [orders, "orderNumber", ["100"]]]
      )
    }))

  it.effect("fails with a FaultError for an undeclared fault", () =>
    Effect.gen(function*() {
      const { layer } = transport(() =>
        xml(
          envelope11(
            "<env:Fault><faultcode>env:Server</faultcode><faultstring>INVALID_INPUT</faultstring></env:Fault>"
          ),
          500
        )
      )
      const client = yield* SoapClient.make(OrderLookup).pipe(Effect.provide(layer))
      const error = yield* client.lookupOrder({ customer: "C7", orderNumber: "201" }).pipe(Effect.flip)
      assert.strictEqual(error._tag, "SoapClientError")
      assert.strictEqual(error.reason._tag, "FaultError")
      if (error.reason._tag !== "FaultError") return
      assert.deepStrictEqual([error.reason.kind, error.reason.reason, error.reason.status], [
        "Receiver",
        "INVALID_INPUT",
        500
      ])
      assert.deepStrictEqual(error.reason.code, { namespace: soap11, localName: "Server" })
      assert.isFalse(error.isRetryable)
    }))

  it.effect("fails with the decoded detail of a declared fault, and sends headers and WS-Security", () =>
    Effect.gen(function*() {
      const fault = envelope11(
        `<env:Fault><faultcode>env:Client.validationError</faultcode><faultstring>Validation error occurred.</faultstring>` +
          `<detail><o:ValidationFault xmlns:o="${orders}"><o:ValidationError><o:Message>Invalid page</o:Message>` +
          `<o:Path>/o:GetOrdersRequest[1]</o:Path></o:ValidationError></o:ValidationFault></detail>` +
          `</env:Fault>`
      )
      const { layer, sent } = transport(() => xml(fault, 500))
      const error = yield* Effect.gen(function*() {
        const client = yield* SoapClient.make(OrdersService)
        return yield* client.GetOrders({ Paging: { Page: 0 } }, {
          headers: { common: { IncludeDetails: true } }
        })
      }).pipe(Effect.provide([layer, OrdersAuthLive]), Effect.flip)
      assert.instanceOf(error, ValidationFault)
      if (!(error instanceof ValidationFault)) return
      assert.deepStrictEqual(error.ValidationError, [{
        Message: "Invalid page",
        Path: "/o:GetOrdersRequest[1]"
      }])

      const decoded = yield* sentEnvelope(sent[0])
      assert.deepStrictEqual(decoded.header.map((block) => [block.namespace, block.localName]), [
        [orders, "RequestHeader"],
        [WsSecurity.wsseNamespace, "Security"]
      ])
      const security = decoded.header[1]
      const token = security.children.find((child) => typeof child !== "string" && child.localName === "UsernameToken")
      assert.isDefined(token)
      if (token === undefined || typeof token === "string") return
      assert.deepStrictEqual(
        token.children.flatMap((child) => typeof child === "string" ? [] : [[child.localName, child.children]]),
        [["Username", ["alice"]], ["Password", ["secret"]]]
      )
      const [body] = decoded.body
      assert.strictEqual(body.name, "o:GetOrdersRequest")
    }))

  it.effect("fails when a response header must be understood", () =>
    Effect.gen(function*() {
      const { layer } = transport(() =>
        xml(envelope11(
          lookupSuccess.slice(lookupSuccess.indexOf("<ns2:lookupOrderResponse"), lookupSuccess.indexOf("</env:Body>")),
          `<x:Session xmlns:x="urn:x" env:mustUnderstand="1"/>`
        ))
      )
      const client = yield* SoapClient.make(OrderLookup).pipe(Effect.provide(layer))
      const error = yield* client.lookupOrder({ customer: "C7", orderNumber: "100" }).pipe(Effect.flip)
      assert.strictEqual(error.reason._tag, "MustUnderstandError")
    }))

  it.effect("reports responses without an envelope as transport errors", () =>
    Effect.gen(function*() {
      const { layer } = transport(() => new Response("Service Unavailable", { status: 503 }))
      const client = yield* SoapClient.make(OrderLookup).pipe(Effect.provide(layer))
      const error = yield* client.lookupOrder({ customer: "C7", orderNumber: "100" }).pipe(Effect.flip)
      assert.strictEqual(error.reason._tag, "TransportError")
      assert.strictEqual(error.status, 503)
      assert.isTrue(error.isRetryable)
    }))

  it.effect("fails when a response has a mandatory WS-Security header", () =>
    Effect.gen(function*() {
      const response = `<o:GetOrdersResponse xmlns:o="${orders}"><o:Results><o:TotalResults>0` +
        `</o:TotalResults></o:Results></o:GetOrdersResponse>`
      const security = `<wsse:Security xmlns:wsse="${WsSecurity.wsseNamespace}" env:mustUnderstand="1"/>`
      const { layer } = transport(() => xml(envelope11(response, security)))
      const error = yield* Effect.gen(function*() {
        const client = yield* SoapClient.make(OrdersService)
        return yield* client.GetOrders({})
      }).pipe(Effect.provide([layer, OrdersAuthLive]), Effect.flip)
      assert.strictEqual(error._tag, "SoapClientError")
      if (error._tag !== "SoapClientError") return
      assert.strictEqual(error.reason._tag, "MustUnderstandError")
    }))

  it.effect("reads only XML media types as envelopes, and fails when the body cannot be read", () =>
    Effect.gen(function*() {
      const Notify = Soap.operation("Notify", {
        input: Schema.Struct({ id: Schema.String }).pipe(Soap.element(orders, "Notify"))
      })
      const Notifications = SoapService.make("Notifications").add(Notify)
      const call = (response: () => Response) =>
        Effect.gen(function*() {
          const client = yield* SoapClient.make(Notifications)
          return yield* client.Notify({ id: "1" })
        }).pipe(Effect.provide(transport(response).layer))

      assert.isUndefined(yield* call(() => new Response(null, { status: 200 })))
      const parameterOnly = yield* call(() => xml(envelope11(""), 200, "text/plain; note=xml")).pipe(Effect.flip)
      assert.strictEqual(parameterOnly.reason._tag, "TransportError")
      const unreadable = yield* call(() =>
        new Response(new ReadableStream({ start: (controller) => controller.error(new Error("reset")) }), {
          status: 200,
          headers: { "content-type": "text/plain" }
        })
      ).pipe(Effect.flip)
      assert.strictEqual(unreadable.reason._tag, "TransportError")
      assert.strictEqual(unreadable.status, 200)
    }))

  it.effect("sends SOAP 1.2 with the action as a media type parameter", () =>
    Effect.gen(function*() {
      const tempuri = "http://tempuri.org/"
      const Add = Soap.operation("Add", {
        action: "http://tempuri.org/Add",
        input: Schema.Struct({ intA: Schema.Number, intB: Schema.Number }).pipe(Soap.element(tempuri, "Add")),
        output: Schema.Struct({ AddResult: Schema.Number }).pipe(Soap.element(tempuri, "AddResponse"))
      })
      const Calculator = SoapService.make("Calculator", { version: "1.2" }).add(Add)
      const { layer, sent } = transport(() =>
        xml(
          `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">` +
            `<soap:Body><AddResponse xmlns="${tempuri}"><AddResult>5</AddResult></AddResponse></soap:Body></soap:Envelope>`,
          200,
          "application/soap+xml; charset=utf-8"
        )
      )
      const client = yield* SoapClient.make(Calculator).pipe(Effect.provide(layer))
      assert.deepStrictEqual(yield* client.Add({ intA: 2, intB: 3 }), { AddResult: 5 })
      assert.include(contentType(sent[0]), "application/soap+xml")
      assert.include(contentType(sent[0]), "action=\"http://tempuri.org/Add\"")
    }))

  it.effect("runs service middleware in the order attached, then operation middleware", () =>
    Effect.gen(function*() {
      const calls: Array<string> = []
      const recording = (name: string): SoapMiddleware.Implementation => ({
        call: ({ next, request }) =>
          Effect.suspend(() => {
            calls.push(name)
            return next(request)
          })
      })
      class A extends SoapMiddleware.Service<A>()("test/A") {}
      class B extends SoapMiddleware.Service<B>()("test/B") {}
      class C extends SoapMiddleware.Service<C>()("test/C") {}
      const Ping = Soap.operation("Ping", { input: Schema.Struct({}).pipe(Soap.element(orders, "Ping")) })
      const Pings = SoapService.make("Pings").middleware(A).add(Ping.middleware(C)).middleware(B)
      const { layer } = transport(() => xml("", 200))
      const result = yield* Effect.gen(function*() {
        const client = yield* SoapClient.make(Pings)
        return yield* client.Ping({})
      }).pipe(
        Effect.provide([
          layer,
          Layer.succeed(A)(recording("A")),
          Layer.succeed(B)(recording("B")),
          Layer.succeed(C)(recording("C"))
        ])
      )
      assert.isUndefined(result)
      assert.deepStrictEqual(calls, ["A", "B", "C"])
    }))

  it.effect("fails with the decoded detail of a declared SOAP 1.2 fault", () =>
    Effect.gen(function*() {
      const soap12 = "http://www.w3.org/2003/05/soap-envelope"
      const Get = Soap.operation("Get", {
        input: Schema.Struct({}).pipe(Soap.element(orders, "Get")),
        faults: [ValidationFaultXml]
      })
      const Service = SoapService.make("Orders12", { version: "1.2" }).add(Get)
      const { layer } = transport(() =>
        xml(
          `<env:Envelope xmlns:env="${soap12}"><env:Body><env:Fault><env:Code><env:Value>env:Sender</env:Value>` +
            `</env:Code><env:Reason><env:Text xml:lang="en">Invalid</env:Text></env:Reason><env:Detail>` +
            `<o:ValidationFault xmlns:o="${orders}"><o:ValidationError><o:Message>Bad id</o:Message>` +
            `</o:ValidationError></o:ValidationFault></env:Detail></env:Fault></env:Body></env:Envelope>`,
          400,
          "application/soap+xml; charset=utf-8"
        )
      )
      const client = yield* SoapClient.make(Service).pipe(Effect.provide(layer))
      const error = yield* client.Get({}).pipe(Effect.flip)
      assert.instanceOf(error, ValidationFault)
      if (!(error instanceof ValidationFault)) return
      assert.deepStrictEqual(error.ValidationError, [{ Message: "Bad id" }])
    }))

  it.effect("falls back to a FaultError when a declared fault's detail does not match its Schema", () =>
    Effect.gen(function*() {
      const fault = envelope11(
        `<env:Fault><faultcode>env:Client</faultcode><faultstring>Invalid</faultstring><detail>` +
          `<o:ValidationFault xmlns:o="${orders}"><o:ValidationError><o:Message><o:Nested/></o:Message>` +
          `</o:ValidationError></o:ValidationFault></detail></env:Fault>`
      )
      const { layer } = transport(() => xml(fault, 500))
      const error = yield* Effect.gen(function*() {
        const client = yield* SoapClient.make(OrdersService)
        return yield* client.GetOrders({})
      }).pipe(Effect.provide([layer, OrdersAuthLive]), Effect.flip)
      assert.strictEqual(error._tag, "SoapClientError")
      if (error._tag !== "SoapClientError" || error.reason._tag !== "FaultError") {
        return assert.fail("expected a FaultError")
      }
      assert.deepStrictEqual([error.reason.kind, error.reason.reason], ["Sender", "Invalid"])
      assert.strictEqual(error.reason.detail.length, 1)
    }))

  it.effect("keeps Retry-After on responses without an envelope", () =>
    Effect.gen(function*() {
      const { layer } = transport(() =>
        new Response("<html>busy</html>", { status: 503, headers: { "content-type": "text/html", "retry-after": "5" } })
      )
      const client = yield* SoapClient.make(OrderLookup).pipe(Effect.provide(layer))
      const error = yield* client.lookupOrder({ customer: "C7", orderNumber: "100" }).pipe(Effect.flip)
      assert.strictEqual(error.reason._tag, "TransportError")
      assert.deepStrictEqual(error.retryAfter, Duration.seconds(5))
    }))

  it.effect("throws when the client is made for an invalid action or prefix", () =>
    Effect.gen(function*() {
      const { layer } = transport(() => xml("", 200))
      const Get = Soap.operation("Get", { action: "Get", input: Schema.Struct({}).pipe(Soap.element(orders, "Get")) })
      const relative = yield* SoapClient.make(SoapService.make("S", { version: "1.2" }).add(Get)).pipe(
        Effect.provide(layer),
        Effect.exit
      )
      assert.isTrue(Exit.hasDies(relative))
      const Ping = Soap.operation("Ping", { input: Schema.Struct({}).pipe(Soap.element(orders, "Ping")) })
      const prefix = yield* SoapClient.make(SoapService.make("S", { prefixes: { soapenv: orders } }).add(Ping)).pipe(
        Effect.provide(layer),
        Effect.exit
      )
      assert.isTrue(Exit.hasDies(prefix))
    }))

  it("throws when an operation is added twice", () => {
    assert.throws(() => SoapService.make("S").add(GetOrders).add(GetOrders), /already has an operation named GetOrders/)
  })
})
