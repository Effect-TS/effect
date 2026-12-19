import { assert, describe, it } from "@effect/vitest"
import { Effect, Option, Stream } from "effect"
import { Xml } from "effect/encoding"
import { SoapEnvelope } from "effect/soap"

const soap11 = SoapEnvelope.envelopeNamespaces["1.1"]
const soap12 = SoapEnvelope.envelopeNamespaces["1.2"]
const orders = "urn:example:orders"
const wsse = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"
const textEncoder = new TextEncoder()

// Responses
const lookupSuccess = `<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Header/><env:Body>` +
  `<ns2:lookupOrderResponse xmlns:ns2="urn:example:orders"><ns2:customer>C7` +
  `</ns2:customer><ns2:orderNumber>100</ns2:orderNumber><ns2:orderDate>2026-11-12+01:00</ns2:orderDate>` +
  `<ns2:shipped>true</ns2:shipped><ns2:name>John Doe</ns2:name><ns2:address>123 Main St, Anytown, UK</ns2:address>` +
  `</ns2:lookupOrderResponse></env:Body></env:Envelope>`

const lookupFault = `<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Header/><env:Body>` +
  `<env:Fault><faultcode>env:Server</faultcode><faultstring>INVALID_INPUT</faultstring></env:Fault></env:Body>` +
  `</env:Envelope>`

const asmxSuccess = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope ` +
  `xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ` +
  `xmlns:xsd="http://www.w3.org/2001/XMLSchema"><soap:Body><AddResponse xmlns="http://tempuri.org/">` +
  `<AddResult>5</AddResult></AddResponse></soap:Body></soap:Envelope>`

// Synthetic responses
const invalidId = "Invalid ID value.  '9999' is not a valid order ID"
const xpath = "/o:GetOrders[1]/o:OrderReferences[1]/o:OrderId[1]"

const validationFault = `<?xml version="1.0" encoding="UTF-8"?>
<SOAP-ENV:Envelope xmlns:SOAP-ENV="${soap11}" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <SOAP-ENV:Body>
    <SOAP-ENV:Fault xmlns:o="${orders}">
      <faultcode>SOAP-ENV:Client.validationError</faultcode>
      <faultstring>Validation error occurred. ${invalidId}</faultstring>
      <detail>
        <o:ValidationFault>
          <o:ValidationError>
            <o:Message>${invalidId}</o:Message>
            <o:DetailMessage>${invalidId}</o:DetailMessage>
            <o:Xpath>${xpath}</o:Xpath>
          </o:ValidationError>
        </o:ValidationFault>
      </detail>
    </SOAP-ENV:Fault>
  </SOAP-ENV:Body>
</SOAP-ENV:Envelope>`

const timeouts = "http://www.example.org/timeouts"
const rpc = "http://www.w3.org/2003/05/soap-rpc"

const soap12Fault = `<env:Envelope xmlns:env="${soap12}" xmlns:m="${timeouts}" xmlns:rpc="${rpc}">
  <env:Body>
    <env:Fault>
      <env:Code>
        <env:Value>env:Sender</env:Value>
        <env:Subcode>
          <env:Value>rpc:BadArguments</env:Value>
          <env:Subcode><env:Value> m:MessageTimeout </env:Value></env:Subcode>
        </env:Subcode>
      </env:Code>
      <env:Reason>
        <env:Text xml:lang="en">Sender Timeout</env:Text>
        <env:Text xml:lang="de">Sender Zeitüberschreitung</env:Text>
      </env:Reason>
      <env:Node> http://jetnet.example.org/eNode </env:Node>
      <env:Role>http://www.w3.org/2003/05/soap-envelope/role/ultimateReceiver</env:Role>
      <env:Detail>
        <m:MaxTime>P5M</m:MaxTime>
      </env:Detail>
    </env:Fault>
  </env:Body>
</env:Envelope>`

const envelope11 = (content: string, attributes = "") =>
  `<env:Envelope xmlns:env="${soap11}" xmlns:t="urn:t"${attributes}>${content}</env:Envelope>`
const envelope12 = (content: string, attributes = "") =>
  `<env:Envelope xmlns:env="${soap12}" xmlns:t="urn:t"${attributes}>${content}</env:Envelope>`

// Drops the bindings in scope, which differ between documents with the same
// elements, and copies attributes to plain objects
type Tree = string | {
  readonly name: string
  readonly namespace: string | undefined
  readonly localName: string | undefined
  readonly attributes: Record<string, string>
  readonly children: ReadonlyArray<Tree>
}
const tree = (node: Xml.Element | string): Tree =>
  typeof node === "string" ? node : {
    name: node.name,
    namespace: node.namespace,
    localName: node.localName,
    attributes: { ...node.attributes },
    children: node.children.map(tree)
  }
const trees = (envelope: SoapEnvelope.Envelope) => ({
  version: envelope.version,
  header: envelope.header.map(tree),
  body: envelope.body.map(tree)
})
// Also drops namespace declarations, which encoding adds for inherited bindings
const bare = (node: Xml.Element | string): Tree =>
  typeof node === "string" ? node : {
    name: node.name,
    namespace: node.namespace,
    localName: node.localName,
    attributes: Object.fromEntries(
      Object.entries(node.attributes).filter(([name]) => name !== "xmlns" && !name.startsWith("xmlns:"))
    ),
    children: node.children.map(bare)
  }
const comparableFault = (fault: SoapEnvelope.Fault | undefined) =>
  fault === undefined ? undefined : { ...fault, detail: fault.detail.map(bare) }

const textOf = (element: Xml.Element): string =>
  element.children.map((child) => typeof child === "string" ? child : textOf(child)).join("")
const childNamed = (element: Xml.Element, localName: string): Xml.Element => {
  const found = element.children.find((child) => typeof child !== "string" && child.localName === localName)
  assert.isDefined(found)
  return found as Xml.Element
}

const chunks = (bytes: Uint8Array, size: number): Array<Uint8Array> => {
  const out: Array<Uint8Array> = []
  for (let i = 0; i < bytes.length; i += size) out.push(bytes.subarray(i, i + size))
  return out
}
const byteStream = (bytes: Uint8Array, size: number) => Stream.fromIterable(chunks(bytes, size))

const latin1 = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0))
const utf16le = (text: string): Uint8Array => {
  const out = new Uint8Array(2 + text.length * 2)
  out[0] = 0xFF
  out[1] = 0xFE
  for (let i = 0; i < text.length; i++) {
    out[2 + 2 * i] = text.charCodeAt(i) & 0xFF
    out[3 + 2 * i] = text.charCodeAt(i) >> 8
  }
  return out
}

const failure = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.map(Effect.flip(effect), (error) => {
    assert.isTrue(SoapEnvelope.isSoapEnvelopeError(error))
    const soapError = error as SoapEnvelope.SoapEnvelopeError
    return [soapError.kind, soapError.message]
  })

const decodedFault = (xml: string) => Effect.flatMap(SoapEnvelope.decodeString(xml), SoapEnvelope.fault)

describe("SoapEnvelope", () => {
  it("identifies SoapEnvelope errors", () => {
    const error = new SoapEnvelope.SoapEnvelopeError({ kind: "InvalidEnvelope", message: "boom" })
    assert.isTrue(SoapEnvelope.isSoapEnvelopeError(error))
    assert.strictEqual(error._tag, "SoapEnvelopeError")
    assert.isFalse(SoapEnvelope.isSoapEnvelopeError({ _tag: "SoapEnvelopeError" }))
    assert.isFalse(SoapEnvelope.isSoapEnvelopeError(new Xml.XmlError({ kind: "Syntax", message: "boom" })))
  })

  describe("decoding", () => {
    it.effect("decodes a SOAP 1.1 response with an empty Header", () =>
      Effect.gen(function*() {
        const envelope = yield* SoapEnvelope.decodeString(lookupSuccess)
        assert.strictEqual(envelope.version, "1.1")
        assert.deepStrictEqual(envelope.header, [])
        assert.strictEqual(envelope.body.length, 1)
        const [response] = envelope.body
        assert.strictEqual(response.namespace, "urn:example:orders")
        assert.strictEqual(response.localName, "lookupOrderResponse")
        assert.deepStrictEqual(Option.getOrUndefined(Xml.resolveQName(response, "env:Body")), {
          namespace: soap11,
          localName: "Body"
        })
        assert.deepStrictEqual(
          response.children.map((child) => typeof child === "string" ? child : [child.localName, textOf(child)]),
          [
            ["customer", "C7"],
            ["orderNumber", "100"],
            ["orderDate", "2026-11-12+01:00"],
            ["shipped", "true"],
            ["name", "John Doe"],
            ["address", "123 Main St, Anytown, UK"]
          ]
        )
        assert.isUndefined(yield* SoapEnvelope.fault(envelope))
      }))

    it.effect("decodes a SOAP 1.2 response with an XML declaration and a default namespace", () =>
      Effect.gen(function*() {
        const envelope = yield* SoapEnvelope.decodeString(asmxSuccess)
        assert.deepStrictEqual(trees(envelope), {
          version: "1.2",
          header: [],
          body: [{
            name: "AddResponse",
            namespace: "http://tempuri.org/",
            localName: "AddResponse",
            attributes: { xmlns: "http://tempuri.org/" },
            children: [{
              name: "AddResult",
              namespace: "http://tempuri.org/",
              localName: "AddResult",
              attributes: {},
              children: ["5"]
            }]
          }]
        })
        assert.strictEqual(
          Option.getOrUndefined(Xml.resolveQName(envelope.body[0], "xsi:type"))?.namespace,
          "http://www.w3.org/2001/XMLSchema-instance"
        )
      }))

    it.effect("decodes byte streams split into tiny chunks", () =>
      Effect.gen(function*() {
        for (const xml of [lookupSuccess, asmxSuccess, validationFault, soap12Fault]) {
          const expected = trees(yield* SoapEnvelope.decodeString(xml))
          const bytes = textEncoder.encode(xml)
          for (const size of [1, 2, 3, 7]) {
            assert.deepStrictEqual(trees(yield* SoapEnvelope.decodeStream(byteStream(bytes, size))), expected)
          }
          assert.deepStrictEqual(trees(yield* SoapEnvelope.decodeBytes(bytes, { charset: "UTF-8" })), expected)
        }
        // The same effect can be run again
        const decode = SoapEnvelope.decodeStream(byteStream(textEncoder.encode(soap12Fault), 1))
        assert.deepStrictEqual(trees(yield* decode), trees(yield* decode))
        const decodeString = SoapEnvelope.decodeString(soap12Fault)
        assert.deepStrictEqual(trees(yield* decodeString), trees(yield* decodeString))
      }))

    it.effect("decodes other charsets with a TextDecoder", () =>
      Effect.gen(function*() {
        const xml = `<?xml version="1.0" encoding="ISO-8859-1"?>` +
          envelope11(`<env:Body><t:name>Müller, café</t:name></env:Body>`)
        const bytes = latin1(xml)
        for (const charset of ["ISO-8859-1", " \"iso-8859-1\" ", "latin1"]) {
          const envelope = yield* SoapEnvelope.decodeBytes(bytes, { charset })
          assert.strictEqual(textOf(envelope.body[0]), "Müller, café")
        }
        const split = yield* SoapEnvelope.decodeStream(byteStream(bytes, 1), { charset: "iso-8859-1" })
        assert.strictEqual(textOf(split.body[0]), "Müller, café")
        // Without the charset the bytes are read as UTF-8, which the declaration contradicts
        const error = yield* Effect.flip(SoapEnvelope.decodeBytes(bytes))
        assert.strictEqual(error.kind, "Xml")
        assert.isTrue(Xml.isXmlError(error.cause))
        assert.strictEqual((error.cause as Xml.XmlError).kind, "Unsupported")

        // Multi-byte code units split between chunks
        const utf16 = utf16le(envelope12(`<env:Body><t:name>Zeitüberschreitung ✓</t:name></env:Body>`))
        for (const size of [1, 3]) {
          const envelope = yield* SoapEnvelope.decodeStream(byteStream(utf16, size), { charset: "utf-16" })
          assert.strictEqual(textOf(envelope.body[0]), "Zeitüberschreitung ✓")
        }
      }))

    it.effect("fails on unknown charsets and bytes that are invalid in the charset", () =>
      Effect.gen(function*() {
        const bytes = textEncoder.encode(lookupSuccess)
        assert.deepStrictEqual(yield* failure(SoapEnvelope.decodeBytes(bytes, { charset: "x-unknown" })), [
          "Charset",
          `unsupported charset "x-unknown"`
        ])
        // A UTF-16 document cut in the middle of a code unit
        const utf16 = utf16le(lookupSuccess)
        const truncated = utf16.subarray(0, utf16.length - 1)
        const error = yield* Effect.flip(SoapEnvelope.decodeStream(byteStream(truncated, 5), { charset: "utf-16le" }))
        assert.deepStrictEqual([error.kind, error.message], ["Charset", "invalid utf-16le bytes"])
        assert.instanceOf(error.cause, TypeError)
      }))

    it.effect("passes failures of the byte stream through unchanged", () =>
      Effect.gen(function*() {
        // An upstream XmlError is not mistaken for a decoding failure
        const upstream = new Xml.XmlError({ kind: "Syntax", message: "upstream" })
        const stream = Stream.concat(
          Stream.make(textEncoder.encode(lookupSuccess.slice(0, 40))),
          Stream.fail(upstream)
        )
        assert.strictEqual(yield* Effect.flip(SoapEnvelope.decodeStream(stream)), upstream)
        assert.strictEqual(yield* Effect.flip(SoapEnvelope.decodeStream(stream, { charset: "latin1" })), upstream)
        const other = Stream.fail("closed" as const)
        assert.strictEqual(yield* Effect.flip(SoapEnvelope.decodeStream(other)), "closed")
      }))

    it.effect("reports XML failures with the XmlError as cause", () =>
      Effect.gen(function*() {
        const malformed = yield* Effect.flip(SoapEnvelope.decodeString(envelope11("<env:Body></env:Envelope>")))
        assert.strictEqual(malformed.kind, "Xml")
        assert.isTrue(Xml.isXmlError(malformed.cause))
        assert.strictEqual(malformed.message, (malformed.cause as Xml.XmlError).message)
        assert.strictEqual((malformed.cause as Xml.XmlError).kind, "Syntax")

        const undeclared = yield* Effect.flip(SoapEnvelope.decodeString(envelope11("<env:Body><x:a/></env:Body>")))
        assert.strictEqual((undeclared.cause as Xml.XmlError).kind, "Syntax")

        // Each header block and Body child has its own maxElementSize
        const body = "<env:Body><t:a>12345</t:a><t:b>12345</t:b></env:Body>"
        const decoded = yield* SoapEnvelope.decodeString(envelope11(body), { maxElementSize: 8 })
        assert.strictEqual(decoded.body.length, 2)
        const large = yield* Effect.flip(SoapEnvelope.decodeString(envelope11(body), { maxElementSize: 7 }))
        assert.strictEqual((large.cause as Xml.XmlError).kind, "Limit")
        const deep = yield* Effect.flip(SoapEnvelope.decodeString(envelope11(body), { maxDepth: 2 }))
        assert.strictEqual((deep.cause as Xml.XmlError).kind, "Limit")
        const token = yield* Effect.flip(SoapEnvelope.decodeString(envelope11(body), { maxTokenSize: 8 }))
        assert.strictEqual((token.cause as Xml.XmlError).kind, "Limit")
      }))

    it("throws for invalid options", () => {
      assert.throws(() => SoapEnvelope.decodeString(lookupSuccess, { versions: [] }), /versions must not be empty/)
      assert.throws(() => SoapEnvelope.decodeString(lookupSuccess, { maxDepth: 0 }), /maxDepth must be positive/)
      assert.throws(
        () => SoapEnvelope.decodeStream(Stream.empty, { maxElementSize: -1 }),
        /maxElementSize must be positive/
      )
    })

    it.effect("rejects roots that are not SOAP envelopes", () =>
      Effect.gen(function*() {
        const html = yield* Effect.flip(SoapEnvelope.decodeString("<html><body>Bad Gateway<br></body></html>"))
        assert.deepStrictEqual([html.kind, html.namespace, html.message], [
          "NotEnvelope",
          "",
          "expected a SOAP Envelope, found <html>"
        ])
        const body = yield* Effect.flip(SoapEnvelope.decodeString(`<env:Body xmlns:env="${soap11}"/>`))
        assert.deepStrictEqual([body.kind, body.namespace], ["NotEnvelope", soap11])

        const unknown = yield* Effect.flip(
          SoapEnvelope.decodeString(`<e:Envelope xmlns:e="urn:x"><e:Body/></e:Envelope>`)
        )
        assert.deepStrictEqual([unknown.kind, unknown.namespace, unknown.message], [
          "VersionMismatch",
          "urn:x",
          `SOAP Envelope namespace "urn:x" is not supported`
        ])
        const unqualified = yield* Effect.flip(SoapEnvelope.decodeString("<Envelope><Body/></Envelope>"))
        assert.deepStrictEqual([unqualified.kind, unqualified.namespace, unqualified.message], [
          "VersionMismatch",
          "",
          "SOAP Envelope has no namespace"
        ])
        const notAccepted = yield* Effect.flip(SoapEnvelope.decodeString(asmxSuccess, { versions: ["1.1"] }))
        assert.deepStrictEqual([notAccepted.kind, notAccepted.namespace, notAccepted.message], [
          "VersionMismatch",
          soap12,
          "expected a SOAP 1.1 Envelope, found SOAP 1.2"
        ])
        assert.strictEqual((yield* SoapEnvelope.decodeString(asmxSuccess, { versions: ["1.2"] })).version, "1.2")
      }))

    it.effect("rejects a DOCTYPE", () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* failure(SoapEnvelope.decodeString("<!DOCTYPE html><html></html>")), [
          "InvalidEnvelope",
          "a SOAP message must not have a DOCTYPE, found <!DOCTYPE html>"
        ])
        const withSubset = `<!DOCTYPE env:Envelope [<!ENTITY x "y">]>` + envelope11("<env:Body>&x;</env:Body>")
        assert.deepStrictEqual(yield* failure(SoapEnvelope.decodeString(withSubset)), [
          "InvalidEnvelope",
          "a SOAP message must not have a DOCTYPE, found <!DOCTYPE env:Envelope>"
        ])
      }))

    it.effect("requires an optional Header followed by one Body", () =>
      Effect.gen(function*() {
        const cases: ReadonlyArray<readonly [string, string]> = [
          [envelope11(""), "SOAP Envelope has no Body"],
          [envelope11("<env:Header/>"), "SOAP Envelope has no Body"],
          [envelope11("<env:Body/><env:Header/>"), "unexpected <env:Header> after the SOAP Body"],
          [envelope11("<env:Body/><env:Body/>"), "unexpected <env:Body> after the SOAP Body"],
          [envelope11("<env:Header/><env:Header/><env:Body/>"), "expected the SOAP Body, found <env:Header>"],
          [envelope11("<t:x/><env:Body/>"), "expected a SOAP Header or Body, found <t:x>"],
          [envelope11("<e2:Body/>", ` xmlns:e2="${soap12}"`), "expected a SOAP Header or Body, found <e2:Body>"],
          [envelope12("<env:Body/><t:x/>"), "unexpected <t:x> after the SOAP Body"]
        ]
        for (const [xml, message] of cases) {
          assert.deepStrictEqual(yield* failure(SoapEnvelope.decodeString(xml)), ["InvalidEnvelope", message])
        }
      }))

    it.effect("skips elements after the Body in SOAP 1.1", () =>
      Effect.gen(function*() {
        const xml = envelope11(
          `<env:Header><t:h/></env:Header><env:Body><t:a/></env:Body><t:after>text<t:b/></t:after><t:more/>`
        )
        const envelope = yield* SoapEnvelope.decodeString(xml)
        assert.deepStrictEqual(envelope.header.map((block) => block.localName), ["h"])
        assert.deepStrictEqual(envelope.body.map((child) => child.localName), ["a"])
        // The contents of elements after the Body are not collected
        const large = envelope11(`<env:Body><t:a/></env:Body><t:after><t:big>${"x".repeat(100)}</t:big></t:after>`)
        const decoded = yield* SoapEnvelope.decodeString(large, { maxElementSize: 10 })
        assert.deepStrictEqual(decoded.body.map((child) => child.localName), ["a"])
      }))

    it.effect("rejects text outside header blocks and Body children", () =>
      Effect.gen(function*() {
        const cases: ReadonlyArray<readonly [string, string]> = [
          [envelope11("oops<env:Body/>"), "SOAP Envelope must contain only elements, found text"],
          [
            envelope11("<env:Header>oops</env:Header><env:Body/>"),
            "SOAP Header must contain only elements, found text"
          ],
          [envelope12("<env:Body><t:a/>oops</env:Body>"), "SOAP Body must contain only elements, found text"],
          [envelope12("<env:Body><![CDATA[x]]></env:Body>"), "SOAP Body must contain only elements, found text"]
        ]
        for (const [xml, message] of cases) {
          assert.deepStrictEqual(yield* failure(SoapEnvelope.decodeString(xml)), ["InvalidEnvelope", message])
        }
        // Whitespace, comments and text inside elements are fine
        const envelope = yield* SoapEnvelope.decodeString(
          envelope12("\n <!-- c -->\n <env:Body>\n  <t:a> x </t:a>\n </env:Body>\n")
        )
        assert.deepStrictEqual(envelope.body.map(tree), [{
          name: "t:a",
          namespace: "urn:t",
          localName: "a",
          attributes: {},
          children: [" x "]
        }])
      }))

    it.effect("rejects processing instructions in SOAP 1.2 and ignores them in SOAP 1.1", () =>
      Effect.gen(function*() {
        const cases: ReadonlyArray<readonly [string, string]> = [
          [`<?xml version="1.0"?><?pi x?>` + envelope12("<env:Body/>"), "pi"],
          [envelope12("<env:Body><?inside?><t:a/></env:Body>"), "inside"],
          [envelope12("<env:Body><t:a><?deep?></t:a></env:Body>"), "deep"],
          [envelope12("<env:Body/>") + "<?after?>", "after"]
        ]
        for (const [xml, target] of cases) {
          assert.deepStrictEqual(yield* failure(SoapEnvelope.decodeString(xml)), [
            "InvalidEnvelope",
            `a SOAP 1.2 message must not contain processing instructions, found <?${target}?>`
          ])
        }
        const envelope = yield* SoapEnvelope.decodeString(
          `<?xml version="1.0"?><?pi x?>` + envelope11("<env:Body><?inside?><t:a><?deep?>x</t:a></env:Body>") +
            "<?after?>"
        )
        assert.deepStrictEqual(envelope.body.map(tree), [{
          name: "t:a",
          namespace: "urn:t",
          localName: "a",
          attributes: {},
          children: ["x"]
        }])
      }))

    it.effect("fails at the root before reading the rest of the document", () =>
      Effect.gen(function*() {
        // The rest is not well-formed, but the root is reported first
        const error = yield* Effect.flip(
          SoapEnvelope.decodeStream(byteStream(textEncoder.encode("<html><br></html>"), 1))
        )
        assert.strictEqual(error.kind, "NotEnvelope")
      }))
  })

  describe("fault", () => {
    it.effect("reads a SOAP 1.1 fault", () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(comparableFault(yield* decodedFault(lookupFault)), {
          version: "1.1",
          kind: "Receiver",
          code: { namespace: soap11, localName: "Server" },
          subcodes: [],
          reason: "INVALID_INPUT",
          reasons: [{ lang: undefined, text: "INVALID_INPUT" }],
          node: undefined,
          role: undefined,
          detail: []
        })
      }))

    it.effect("reads a fault with a dotted code and a detail", () =>
      Effect.gen(function*() {
        const fault = yield* decodedFault(validationFault)
        assert.isDefined(fault)
        if (fault === undefined) return
        assert.strictEqual(fault.kind, "Sender")
        assert.deepStrictEqual(fault.code, { namespace: soap11, localName: "Client.validationError" })
        assert.strictEqual(fault.reason, `Validation error occurred. ${invalidId}`)
        assert.strictEqual(fault.detail.length, 1)
        const [entry] = fault.detail
        assert.deepStrictEqual([entry.namespace, entry.localName], [orders, "ValidationFault"])
        const error = childNamed(entry, "ValidationError")
        assert.strictEqual(error.namespace, orders)
        assert.deepStrictEqual(
          ["Message", "DetailMessage", "Xpath"].map((name) => textOf(childNamed(error, name))),
          [invalidId, invalidId, xpath]
        )
      }))

    it.effect("reads a SOAP 1.2 fault with subcodes, reasons, node, role and detail", () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(comparableFault(yield* decodedFault(soap12Fault)), {
          version: "1.2",
          kind: "Sender",
          code: { namespace: soap12, localName: "Sender" },
          subcodes: [{ namespace: rpc, localName: "BadArguments" }, {
            namespace: timeouts,
            localName: "MessageTimeout"
          }],
          reason: "Sender Timeout",
          reasons: [{ lang: "en", text: "Sender Timeout" }, { lang: "de", text: "Sender Zeitüberschreitung" }],
          node: "http://jetnet.example.org/eNode",
          role: "http://www.w3.org/2003/05/soap-envelope/role/ultimateReceiver",
          detail: [{ name: "m:MaxTime", namespace: timeouts, localName: "MaxTime", attributes: {}, children: ["P5M"] }]
        })
      }))

    it.effect("classifies fault codes", () =>
      Effect.gen(function*() {
        const fault11 = (code: string) =>
          envelope11(`<env:Body><env:Fault><faultcode>${code}</faultcode><faultstring/></env:Fault></env:Body>`)
        const fault12 = (code: string) =>
          envelope12(
            `<env:Body><env:Fault><env:Code><env:Value>${code}</env:Value></env:Code>` +
              `<env:Reason><env:Text xml:lang="en"/></env:Reason></env:Fault></env:Body>`
          )
        const cases: ReadonlyArray<readonly [string, SoapEnvelope.FaultKind]> = [
          [fault11("env:Client"), "Sender"],
          [fault11("env:Client.Authentication.Expired"), "Sender"],
          [fault11("env:Server.Unavailable"), "Receiver"],
          [fault11("env:VersionMismatch"), "VersionMismatch"],
          [fault11("env:MustUnderstand"), "MustUnderstand"],
          [fault11("env:Clientele"), "Other"],
          [fault11("t:Client"), "Other"],
          [fault11("Client"), "Sender"],
          [fault11("Server.Unavailable"), "Receiver"],
          [fault11("env:Sender"), "Other"],
          [fault11("env:DataEncodingUnknown"), "Other"],
          [fault12("env:Sender"), "Sender"],
          [fault12("env:Receiver"), "Receiver"],
          [fault12("env:MustUnderstand"), "MustUnderstand"],
          [fault12("env:VersionMismatch"), "VersionMismatch"],
          [fault12("env:DataEncodingUnknown"), "DataEncodingUnknown"],
          [fault12("t:Sender"), "Other"],
          [fault12("env:Client"), "Other"],
          [fault12("env:Sender.Detail"), "Other"]
        ]
        for (const [xml, kind] of cases) {
          assert.strictEqual((yield* decodedFault(xml))?.kind, kind, xml)
        }
        // An unqualified SOAP 1.1 code keeps its name
        assert.deepStrictEqual((yield* decodedFault(fault11("Server")))?.code, { namespace: "", localName: "Server" })
        // An unprefixed code is in the default namespace at its element
        const defaulted = yield* decodedFault(
          fault12("env:Receiver").replace(
            "<env:Value>env:Receiver</env:Value>",
            `<env:Value xmlns="${soap12}">Receiver</env:Value>`
          )
        )
        assert.deepStrictEqual([defaulted?.kind, defaulted?.code], ["Receiver", {
          namespace: soap12,
          localName: "Receiver"
        }])
      }))

    it.effect("accepts SOAP 1.1 Fault siblings and qualified extensions", () =>
      Effect.gen(function*() {
        const xml = envelope11(
          `<env:Body><t:before/><env:Fault><faultcode>env:Client</faultcode><faultstring xml:lang="fr">Non</faultstring>` +
            `<faultactor> urn:actor </faultactor><t:extra/><detail a="1"/></env:Fault></env:Body>`
        )
        assert.deepStrictEqual(comparableFault(yield* decodedFault(xml)), {
          version: "1.1",
          kind: "Sender",
          code: { namespace: soap11, localName: "Client" },
          subcodes: [],
          reason: "Non",
          reasons: [{ lang: "fr", text: "Non" }],
          node: "urn:actor",
          role: undefined,
          detail: []
        })
      }))

    it.effect("reads languages and names in other namespaces", () =>
      Effect.gen(function*() {
        const fault12 = yield* decodedFault(envelope12(
          `<env:Body><env:Fault xmlns="urn:default"><env:Code><env:Value>env:Sender</env:Value>` +
            `<env:Subcode><env:Value>xml:Example</env:Value>` +
            `<env:Subcode><env:Value xmlns="">Local</env:Value></env:Subcode></env:Subcode></env:Code>` +
            `<env:Reason><env:Text xml:lang="en">Busy</env:Text><env:Text xml:lang="">Occupé</env:Text>` +
            `</env:Reason></env:Fault></env:Body>`
        ))
        assert.deepStrictEqual([fault12?.subcodes, fault12?.reasons], [
          [{ namespace: "http://www.w3.org/XML/1998/namespace", localName: "Example" }, {
            namespace: "",
            localName: "Local"
          }],
          [{ lang: "en", text: "Busy" }, { lang: undefined, text: "Occupé" }]
        ])
        // SOAP 1.1 fault children are in no namespace, so they undeclare a default
        const fault11 = yield* decodedFault(envelope11(
          `<env:Body><env:Fault xmlns="urn:default"><faultcode xmlns="">Local</faultcode>` +
            `<faultstring xmlns="">x</faultstring><faultactor xmlns="">urn:actor</faultactor></env:Fault></env:Body>`
        ))
        assert.deepStrictEqual([fault11?.code, fault11?.node], [{ namespace: "", localName: "Local" }, "urn:actor"])
      }))

    it.effect("fails on faults that cannot be read", () =>
      Effect.gen(function*() {
        const body11 = (fault: string) => envelope11(`<env:Body>${fault}</env:Body>`)
        const body12 = (fault: string) => envelope12(`<env:Body>${fault}</env:Body>`)
        const reason12 = `<env:Reason><env:Text xml:lang="en">x</env:Text></env:Reason>`
        const code12 = `<env:Code><env:Value>env:Sender</env:Value></env:Code>`
        const cases: ReadonlyArray<readonly [string, string]> = [
          [body11(`<env:Fault><faultstring>x</faultstring></env:Fault>`), "SOAP Fault has no unqualified faultcode"],
          [
            body11(`<env:Fault><faultcode>env:Client</faultcode></env:Fault>`),
            "SOAP Fault has no unqualified faultstring"
          ],
          [
            body11(`<env:Fault><env:faultcode>env:Client</env:faultcode><faultstring/></env:Fault>`),
            "SOAP Fault has no unqualified faultcode"
          ],
          [
            body11(`<env:Fault><faultcode>soap:Server</faultcode><faultstring>x</faultstring></env:Fault>`),
            `SOAP Fault faultcode "soap:Server" is not a qualified name with a declared prefix`
          ],
          [
            body11(`<env:Fault><faultcode>not a name</faultcode><faultstring>x</faultstring></env:Fault>`),
            `SOAP Fault faultcode "not a name" is not a qualified name with a declared prefix`
          ],
          [
            body11(
              `<env:Fault><faultcode>env:Client</faultcode><faultstring>x</faultstring><detail/><detail/></env:Fault>`
            ),
            "SOAP Fault has more than one unqualified detail"
          ],
          [
            body11(
              `<env:Fault><faultcode>env:Client</faultcode><faultstring/></env:Fault>` +
                `<env:Fault><faultcode>env:Client</faultcode><faultstring/></env:Fault>`
            ),
            "SOAP Body has more than one Fault"
          ],
          [
            body12(`<env:Fault>${code12}${reason12}</env:Fault><t:a/>`),
            "a SOAP 1.2 Fault must be the only child of Body"
          ],
          [body12(`<env:Fault>${reason12}</env:Fault>`), "SOAP Fault has no Code"],
          [body12(`<env:Fault><env:Code/>${reason12}</env:Fault>`), "SOAP Fault has no Code/Value"],
          [
            body12(
              `<env:Fault><env:Code><env:Value>env:Sender</env:Value><env:Subcode/></env:Code>${reason12}</env:Fault>`
            ),
            "SOAP Fault has no Subcode/Value"
          ],
          [body12(`<env:Fault>${code12}</env:Fault>`), "SOAP Fault has no Reason"],
          [body12(`<env:Fault>${code12}<env:Reason/></env:Fault>`), "SOAP 1.2 Fault has no Reason/Text"],
          [body12(`<env:Fault>${code12}${reason12}${reason12}</env:Fault>`), "SOAP Fault has more than one Reason"]
        ]
        for (const [xml, message] of cases) {
          assert.deepStrictEqual(yield* failure(decodedFault(xml)), ["InvalidFault", message])
        }
      }))

    it.effect("ignores a Fault outside the envelope namespace", () =>
      Effect.gen(function*() {
        assert.isUndefined(yield* decodedFault(envelope11("<env:Body><t:Fault/></env:Body>")))
        assert.isUndefined(yield* decodedFault(envelope12(`<env:Body><e:Fault xmlns:e="${soap11}"/></env:Body>`)))
      }))

    it.effect("dies on a Body whose elements have no namespaces", () =>
      Effect.gen(function*() {
        const decoded = yield* SoapEnvelope.decodeString(lookupFault)
        // A Fault built by hand inside a decoded Body
        const envelope = {
          ...decoded,
          body: [{ ...decoded.body[0], children: [{ name: "faultcode", attributes: {}, children: [] }] }]
        }
        const defect = yield* SoapEnvelope.fault(envelope).pipe(Effect.catchDefect(Effect.succeed))
        assert.instanceOf(defect, Error)
        assert.include((defect as Error).message, "SoapEnvelope.fault: element <faultcode> has no namespaces")
      }))
  })

  describe("mustUnderstand", () => {
    const t = (localName: string) => ({ namespace: "urn:t", localName })

    it.effect("finds SOAP 1.1 header blocks targeted at the receiver", () =>
      Effect.gen(function*() {
        const envelope = yield* SoapEnvelope.decodeString(envelope11(
          `<env:Header>` +
            `<t:a env:mustUnderstand="1"/>` +
            `<t:b env:mustUnderstand="0"/>` +
            `<t:c env:mustUnderstand="1" env:actor="http://schemas.xmlsoap.org/soap/actor/next"/>` +
            `<t:d env:mustUnderstand="1" env:actor="urn:gateway"/>` +
            `<t:e env:mustUnderstand=" true "/>` +
            `<t:f mustUnderstand="1"/>` +
            `<t:g env:mustUnderstand="1"/>` +
            `<t:h e2:mustUnderstand="1" xmlns:e2="${soap12}"/>` +
            `<t:i env:mustUnderstand="1" env:actor=""/>` +
            `</env:Header><env:Body/>`
        ))
        const names = (blocks: ReadonlyArray<Xml.Element>) => blocks.map((block) => block.localName)
        assert.deepStrictEqual(names(SoapEnvelope.mustUnderstand(envelope, [t("g")])), ["a", "c", "e", "i"])
        assert.deepStrictEqual(
          names(SoapEnvelope.mustUnderstand(envelope, ["a", "c", "e", "g", "i"].map(t))),
          []
        )
        // Names are matched by namespace, not prefix
        assert.deepStrictEqual(
          names(SoapEnvelope.mustUnderstand(envelope, [{ namespace: "urn:other", localName: "a" }])),
          ["a", "c", "e", "g", "i"]
        )
      }))

    it.effect("finds SOAP 1.2 header blocks targeted at the receiver", () =>
      Effect.gen(function*() {
        const role = "http://www.w3.org/2003/05/soap-envelope/role/"
        const envelope = yield* SoapEnvelope.decodeString(envelope12(
          `<env:Header>` +
            `<t:a env:mustUnderstand="true"/>` +
            `<t:b env:mustUnderstand="1" env:role="${role}next"/>` +
            `<t:c env:mustUnderstand="true" env:role="${role}ultimateReceiver"/>` +
            `<t:d env:mustUnderstand="true" env:role="${role}none"/>` +
            `<t:e env:mustUnderstand="false"/>` +
            `<t:f env:mustUnderstand="true" env:role="urn:gateway"/>` +
            `<t:g e1:mustUnderstand="1" xmlns:e1="${soap11}"/>` +
            `<t:h env:mustUnderstand="true" env:actor="urn:gateway"/>` +
            `</env:Header><env:Body/>`
        ))
        const names = (blocks: ReadonlyArray<Xml.Element>) => blocks.map((block) => block.localName)
        assert.deepStrictEqual(names(SoapEnvelope.mustUnderstand(envelope, [])), ["a", "b", "c", "h"])
      }))

    it("throws for header blocks without namespaces", () => {
      const envelope: SoapEnvelope.Envelope = {
        version: "1.1",
        header: [{ name: "t:a", attributes: { "env:mustUnderstand": "1" }, children: [] }],
        body: []
      }
      assert.throws(() => SoapEnvelope.mustUnderstand(envelope, []), /mustUnderstand: element <t:a> has no namespaces/)
    })
  })

  describe("encoding", () => {
    const security: Xml.Element = {
      name: "wsse:Security",
      attributes: { "soapenv:mustUnderstand": "1" },
      children: [{
        name: "wsse:UsernameToken",
        attributes: {},
        children: [{ name: "wsse:Username", attributes: {}, children: ["alice"] }]
      }]
    }
    const request: Xml.Element = {
      name: "o:GetOrders",
      attributes: { "o:version": "2" },
      children: [{
        name: "o:Filter",
        attributes: {},
        children: [{ name: "o:Page", attributes: {}, children: ["2"] }]
      }]
    }

    it.effect("writes an envelope that declares the given namespaces", () =>
      Effect.gen(function*() {
        const xml = yield* SoapEnvelope.encodeString({
          version: "1.1",
          header: [security],
          body: [request],
          namespaces: { wsse, o: orders },
          declaration: true
        })
        assert.strictEqual(
          xml,
          `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="${soap11}" xmlns:wsse="${wsse}" ` +
            `xmlns:o="${orders}"><soapenv:Header><wsse:Security soapenv:mustUnderstand="1"><wsse:UsernameToken>` +
            `<wsse:Username>alice</wsse:Username></wsse:UsernameToken></wsse:Security></soapenv:Header>` +
            `<soapenv:Body><o:GetOrders o:version="2"><o:Filter><o:Page>2` +
            `</o:Page></o:Filter></o:GetOrders></soapenv:Body></soapenv:Envelope>`
        )
        // No Header without header blocks
        assert.strictEqual(
          yield* SoapEnvelope.encodeString({ version: "1.2", header: [], body: [], prefix: "env" }),
          `<env:Envelope xmlns:env="${soap12}"><env:Body></env:Body></env:Envelope>`
        )
        assert.deepStrictEqual(SoapEnvelope.encode({ version: "1.2", body: [] }).map((event) => event._tag), [
          "StartElement",
          "StartElement",
          "EndElement",
          "EndElement"
        ])
      }))

    it.effect("round trips envelopes of both versions", () =>
      Effect.gen(function*() {
        for (const version of ["1.1", "1.2"] as const) {
          const namespace = SoapEnvelope.envelopeNamespaces[version]
          const xml = yield* SoapEnvelope.encodeString({
            version,
            header: [security],
            body: [request],
            namespaces: { wsse, o: orders }
          })
          const envelope = yield* SoapEnvelope.decodeString(xml)
          assert.strictEqual(envelope.version, version)
          assert.deepStrictEqual(envelope.header.map(tree), [{
            name: "wsse:Security",
            namespace: wsse,
            localName: "Security",
            attributes: { "soapenv:mustUnderstand": "1" },
            children: [{
              name: "wsse:UsernameToken",
              namespace: wsse,
              localName: "UsernameToken",
              attributes: {},
              children: [{
                name: "wsse:Username",
                namespace: wsse,
                localName: "Username",
                attributes: {},
                children: ["alice"]
              }]
            }]
          }])
          assert.strictEqual(Option.getOrUndefined(Xml.attribute(envelope.header[0], namespace, "mustUnderstand")), "1")
          assert.strictEqual(SoapEnvelope.mustUnderstand(envelope, []).length, 1)
          assert.strictEqual(
            SoapEnvelope.mustUnderstand(envelope, [{ namespace: wsse, localName: "Security" }]).length,
            0
          )
          assert.deepStrictEqual(envelope.body.map((child) => [child.namespace, child.localName]), [
            [orders, "GetOrders"]
          ])
          // A default namespace and another prefix
          const defaulted = yield* SoapEnvelope.decodeBytes(
            yield* SoapEnvelope.encodeBytes({
              version,
              prefix: "s",
              namespaces: { "": "urn:default" },
              body: [{ name: "Add", attributes: {}, children: [{ name: "a", attributes: {}, children: ["1"] }] }]
            })
          )
          assert.deepStrictEqual(defaulted.body.map(tree), [{
            name: "Add",
            namespace: "urn:default",
            localName: "Add",
            attributes: {},
            children: [{ name: "a", namespace: "urn:default", localName: "a", attributes: {}, children: ["1"] }]
          }])
        }
      }))

    it.effect("re-encodes decoded envelopes", () =>
      Effect.gen(function*() {
        for (const xml of [lookupSuccess, asmxSuccess]) {
          const envelope = yield* SoapEnvelope.decodeString(xml)
          const encoded = yield* SoapEnvelope.encodeString(envelope)
          const decoded = yield* SoapEnvelope.decodeString(encoded)
          assert.deepStrictEqual(decoded.version, envelope.version)
          assert.deepStrictEqual([decoded.header.map(bare), decoded.body.map(bare)], [
            envelope.header.map(bare),
            envelope.body.map(bare)
          ])
        }
      }))

    it.effect("declares the bindings that decoded elements inherited", () =>
      Effect.gen(function*() {
        const xml = envelope12(
          `<env:Header><t:h>r:Value</t:h></env:Header>` +
            `<env:Body><a xmlns="urn:d" t:x="1"><q:b>q:Name</q:b></a><c/></env:Body>`,
          ` xmlns:q="urn:q" xmlns:r="urn:r"`
        )
        const envelope = yield* SoapEnvelope.decodeString(xml)
        const encoded = yield* SoapEnvelope.encodeString({ ...envelope, prefix: "s", namespaces: { "": "urn:other" } })
        const decoded = yield* SoapEnvelope.decodeString(encoded)
        const names = (elements: ReadonlyArray<Xml.Element>) =>
          elements.map((element) => [element.namespace, element.localName])
        assert.deepStrictEqual(names(decoded.header), [["urn:t", "h"]])
        assert.deepStrictEqual(names(decoded.body), [["urn:d", "a"], ["", "c"]])
        const [a] = decoded.body
        const b = childNamed(a, "b")
        assert.deepStrictEqual([b.namespace, Option.getOrUndefined(Xml.attribute(a, "urn:t", "x"))], ["urn:q", "1"])
        assert.deepStrictEqual(Option.getOrUndefined(Xml.resolveQName(decoded.header[0], "r:Value")), {
          namespace: "urn:r",
          localName: "Value"
        })
        assert.deepStrictEqual(Option.getOrUndefined(Xml.resolveQName(b, "q:Name")), {
          namespace: "urn:q",
          localName: "Name"
        })
        assert.deepStrictEqual(decoded.header[0].attributes, {
          "xmlns:env": soap12,
          "xmlns:t": "urn:t",
          "xmlns:q": "urn:q",
          "xmlns:r": "urn:r",
          xmlns: ""
        })
        // Bindings already in scope are not declared again
        const same = yield* SoapEnvelope.encodeString({
          ...envelope,
          prefix: "env",
          namespaces: { t: "urn:t", q: "urn:q", r: "urn:r" }
        })
        assert.include(same, "<t:h>r:Value</t:h>")
      }))

    it.effect("declares the bindings of decoded elements inside elements built by hand", () =>
      Effect.gen(function*() {
        const envelope = yield* SoapEnvelope.decodeString(
          envelope11(`<env:Body><t:a><t:b>r:Value</t:b></t:a></env:Body>`, ` xmlns:r="urn:r"`)
        )
        const [a] = envelope.body
        const wrapper: Xml.Element = {
          name: "w:wrap",
          attributes: { "xmlns:w": "urn:w", "xmlns:t": "urn:t" },
          children: [{ name: "w:inner", attributes: {}, children: [a] }]
        }
        const check = (element: Xml.Element) => {
          const b = childNamed(childNamed(childNamed(element, "inner"), "a"), "b")
          assert.deepStrictEqual([b.namespace, Option.getOrUndefined(Xml.resolveQName(b, "r:Value"))?.namespace], [
            "urn:t",
            "urn:r"
          ])
        }
        const decoded = yield* SoapEnvelope.decodeString(
          yield* SoapEnvelope.encodeString({ version: "1.1", body: [wrapper] })
        )
        check(decoded.body[0])
        // The declarations of the wrapper are in scope, so only r is declared
        assert.deepStrictEqual(childNamed(childNamed(decoded.body[0], "inner"), "a").attributes, {
          "xmlns:env": soap11,
          "xmlns:r": "urn:r"
        })
        const handBuilt: Xml.Element = {
          name: "soapenv:Fault",
          attributes: {},
          children: [
            { name: "faultcode", attributes: {}, children: ["soapenv:Client"] },
            { name: "faultstring", attributes: {}, children: ["x"] },
            { name: "detail", attributes: {}, children: [wrapper] }
          ]
        }
        const fault = yield* decodedFault(yield* SoapEnvelope.encodeString({ version: "1.1", body: [handBuilt] }))
        assert.isDefined(fault)
        if (fault !== undefined) check(fault.detail[0])
      }))

    it.effect("fails with an Xml error on names that cannot be written", () =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(
          SoapEnvelope.encodeString({ version: "1.1", body: [{ name: "1bad", attributes: {}, children: [] }] })
        )
        assert.strictEqual(error.kind, "Xml")
        assert.strictEqual((error.cause as Xml.XmlError).kind, "InvalidEvent")
      }))

    it("throws for invalid prefixes and namespaces", () => {
      const encode = (options: Partial<SoapEnvelope.EncodeOptions>) =>
        SoapEnvelope.encode({ version: "1.1", body: [], ...options })
      for (const prefix of ["", "a:b", "xml", "xmlns"]) {
        assert.throws(() => encode({ prefix }), /invalid envelope prefix/)
      }
      assert.throws(() => encode({ namespaces: { soapenv: "urn:x" } }), /is the envelope prefix/)
      for (
        const namespaces of [
          { xmlns: "urn:x" },
          { xml: "urn:x" },
          { p: "http://www.w3.org/XML/1998/namespace" },
          { p: "http://www.w3.org/2000/xmlns/" },
          { p: "" },
          { "a:b": "urn:x" }
        ]
      ) {
        assert.throws(() => encode({ namespaces }), /cannot bind prefix/)
      }
      // The envelope prefix itself, and the xml prefix, are not declared again
      const [, envelope] = encode({
        declaration: true,
        namespaces: { soapenv: soap11, xml: "http://www.w3.org/XML/1998/namespace" }
      })
      assert.deepStrictEqual(envelope, {
        _tag: "StartElement",
        name: "soapenv:Envelope",
        attributes: { "xmlns:soapenv": soap11 }
      })
    })
  })

  describe("httpHeaders", () => {
    it("returns the headers of each HTTP binding", () => {
      assert.deepStrictEqual(SoapEnvelope.httpHeaders("1.1"), {
        contentType: "text/xml; charset=utf-8",
        headers: { SOAPAction: `""` }
      })
      assert.deepStrictEqual(SoapEnvelope.httpHeaders("1.1", "urn:getOrders"), {
        contentType: "text/xml; charset=utf-8",
        headers: { SOAPAction: `"urn:getOrders"` }
      })
      assert.deepStrictEqual(SoapEnvelope.httpHeaders("1.2"), {
        contentType: "application/soap+xml; charset=utf-8",
        headers: {}
      })
      assert.deepStrictEqual(SoapEnvelope.httpHeaders("1.2", `urn:a"b\\c`), {
        contentType: `application/soap+xml; charset=utf-8; action="urn:a\\"b\\\\c"`,
        headers: {}
      })
      assert.deepStrictEqual(SoapEnvelope.httpHeaders("1.1", ""), SoapEnvelope.httpHeaders("1.1"))
    })

    it("throws for actions that cannot be sent", () => {
      for (const action of ["", "getOrders", "/orders"]) {
        assert.throws(() => SoapEnvelope.httpHeaders("1.2", action), /is not an absolute URI/)
      }
      for (const version of ["1.1", "1.2"] as const) {
        for (const action of ["urn:a\r\nX-Injected:1", "urn:a\u0000", "urn:a\u007f", "urn:a\tb", "urn:a b", "urn:é"]) {
          assert.throws(
            () => SoapEnvelope.httpHeaders(version, action),
            /contains a character other than visible ASCII/
          )
        }
      }
    })
  })
})
