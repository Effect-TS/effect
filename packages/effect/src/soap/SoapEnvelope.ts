/**
 * Encodes and decodes SOAP 1.1 and SOAP 1.2 envelopes and faults.
 *
 * `decodeStream`, `decodeBytes` and `decodeString` check that a message is a
 * SOAP envelope and return its header blocks and Body children as namespaced
 * `Xml` elements. Each element is collected from the decoded events as it
 * arrives, so a response body is read without keeping its events. `fault`
 * reads a Fault in the Body into one model for both versions. `encode`,
 * `encodeString` and `encodeBytes` write envelopes. `mustUnderstand` finds
 * mandatory header blocks that a receiver does not understand, and
 * `httpHeaders` gives the headers of each version's HTTP binding.
 *
 * Decoding rejects what breaks the structure of an envelope and accepts what
 * only breaks a rule for senders:
 *
 * - The root must be `Envelope` in the namespace of an accepted version, with
 *   an optional `Header` and then exactly one `Body`. Text other than
 *   whitespace directly inside `Envelope`, `Header` or `Body` is rejected.
 * - A DOCTYPE is rejected, as both versions forbid it.
 * - Processing instructions are rejected in SOAP 1.2 messages, whose receivers
 *   are told to fault on them. SOAP 1.1 forbids them too but gives receivers
 *   no rule, so they are ignored, as comments are.
 * - Elements after `Body` are rejected in SOAP 1.2. SOAP 1.1 allows them when
 *   they are not in the envelope namespace, though the WS-I Basic Profile
 *   forbids them, so any number of such elements is accepted, with any
 *   content, and they are not returned. An element in the envelope namespace
 *   after `Body`, or text other than whitespace between them, is rejected.
 * - Header blocks and Body children are not checked further, so unqualified
 *   header blocks are accepted.
 *
 * @stability experimental
 * @since 4.2.1
 */
import type * as Arr from "../Array.ts"
import * as Channel from "../Channel.ts"
import * as Data from "../Data.ts"
import * as Effect from "../Effect.ts"
import * as Xml from "../encoding/Xml.ts"
import * as Option from "../Option.ts"
import * as Predicate from "../Predicate.ts"
import * as Stream from "../Stream.ts"

/**
 * A SOAP version: `"1.1"` for the SOAP 1.1 note, `"1.2"` for the SOAP 1.2
 * recommendation.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export type Version = "1.1" | "1.2"

/**
 * The envelope namespace of each SOAP version, which the `Envelope`, `Header`,
 * `Body` and `Fault` elements and the SOAP attributes of header blocks are in.
 *
 * @stability experimental
 * @category constants
 * @since 4.2.1
 */
export const envelopeNamespaces: {
  readonly "1.1": "http://schemas.xmlsoap.org/soap/envelope/"
  readonly "1.2": "http://www.w3.org/2003/05/soap-envelope"
} = Object.freeze({
  "1.1": "http://schemas.xmlsoap.org/soap/envelope/",
  "1.2": "http://www.w3.org/2003/05/soap-envelope"
})

const SoapEnvelopeErrorTypeId = "~effect/soap/SoapEnvelope/SoapEnvelopeError"

/**
 * Error raised when a SOAP envelope or fault cannot be decoded or encoded.
 *
 * **Details**
 *
 * The `kind` field identifies the failure:
 *
 * - `Xml`: the message is not well-formed XML, exceeds a limit, or cannot be
 *   written. `cause` is the `XmlError` and `message` is its message.
 * - `Charset`: the `charset` is unknown, or the bytes are invalid in it.
 *   `cause` is the `TextDecoder` error.
 * - `NotEnvelope`: the root element is not named `Envelope`.
 * - `VersionMismatch`: the root is an `Envelope` in a namespace that is not
 *   the envelope namespace of an accepted version, as SOAP calls a
 *   `VersionMismatch` fault.
 * - `InvalidEnvelope`: the envelope has a DOCTYPE, a forbidden processing
 *   instruction, Header and Body children out of order, no Body, or text
 *   where only elements are allowed.
 * - `InvalidFault`: the Body holds a Fault that `fault` cannot read.
 *
 * For `NotEnvelope` and `VersionMismatch`, `namespace` is the namespace of the
 * root element, or `""` for none.
 *
 * @stability experimental
 * @category errors
 * @since 4.2.1
 */
export class SoapEnvelopeError extends Data.TaggedError("SoapEnvelopeError")<{
  readonly kind: "Xml" | "Charset" | "NotEnvelope" | "VersionMismatch" | "InvalidEnvelope" | "InvalidFault"
  readonly message: string
  readonly namespace?: string | undefined
  readonly cause?: unknown
}> {
  /**
   * Marks this value as a SOAP envelope error for runtime guards.
   *
   * @stability experimental
   * @since 4.2.1
   */
  readonly [SoapEnvelopeErrorTypeId] = SoapEnvelopeErrorTypeId
}

/**
 * Checks whether a value is a `SoapEnvelopeError`.
 *
 * @stability experimental
 * @category guards
 * @since 4.2.1
 */
export const isSoapEnvelopeError = (u: unknown): u is SoapEnvelopeError =>
  Predicate.hasProperty(u, SoapEnvelopeErrorTypeId)

/**
 * A decoded SOAP envelope.
 *
 * **Details**
 *
 * `header` holds the child elements of `Header`, called header blocks, and is
 * empty when there is no `Header`. `body` holds the child elements of `Body`.
 * Both are collected from events decoded with `namespaces: "strict"`: every
 * element has its `namespace` and `localName`, and its `namespaces` include
 * the bindings declared on `Envelope`, so QNames in attribute values and text
 * resolve with `Xml.resolveQName`. Whitespace between the elements is dropped.
 *
 * @see {@link decodeStream} for decoding an envelope
 * @see {@link fault} for reading a Fault in the Body
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Envelope {
  readonly version: Version
  readonly header: ReadonlyArray<Xml.Element>
  readonly body: ReadonlyArray<Xml.Element>
}

/**
 * The class of a SOAP fault, normalized across versions.
 *
 * **Details**
 *
 * Fault codes in the envelope namespace are classified by the codes their
 * version defines. A SOAP 1.1 code is classified by its local name up to the
 * first dot, so `Client.validationError` is `Sender`, and a SOAP 1.1 code
 * without a prefix, in no namespace, is classified as if it had the envelope
 * prefix, so `Server` is `Receiver`:
 *
 * - `Sender`: `Client` (SOAP 1.1) or `Sender` (SOAP 1.2), a problem with the
 *   request.
 * - `Receiver`: `Server` (SOAP 1.1) or `Receiver` (SOAP 1.2), a problem while
 *   processing it.
 * - `MustUnderstand` and `VersionMismatch`: the codes of the same names.
 * - `DataEncodingUnknown`: the SOAP 1.2 code of the same name.
 * - `Other`: any other code, including codes in other namespaces and codes
 *   of the other version, such as `Sender` in SOAP 1.1.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export type FaultKind = "Sender" | "Receiver" | "MustUnderstand" | "VersionMismatch" | "DataEncodingUnknown" | "Other"

/**
 * A human-readable explanation of a fault in one language.
 *
 * **Details**
 *
 * `lang` is the `xml:lang` of the text, or `undefined` when it has none or
 * it is empty, which means the language is unknown.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface FaultReason {
  readonly lang: string | undefined
  readonly text: string
}

/**
 * A SOAP fault, in one model for SOAP 1.1 and SOAP 1.2.
 *
 * **Details**
 *
 * - `code`: the SOAP 1.1 `faultcode` or the SOAP 1.2 `Code/Value`, resolved
 *   against the namespaces in scope. A dotted SOAP 1.1 code keeps its full
 *   local name, such as `Client.validationError`.
 * - `subcodes`: the SOAP 1.2 `Subcode/Value` chain, outermost first. Empty for
 *   SOAP 1.1.
 * - `kind`: the class of `code`, as described by `FaultKind`.
 * - `reason`: the SOAP 1.1 `faultstring`, or the first SOAP 1.2 `Reason/Text`.
 * - `reasons`: every SOAP 1.2 `Reason/Text` with its language, or the SOAP 1.1
 *   `faultstring` as the only entry.
 * - `node`: the SOAP 1.1 `faultactor` or SOAP 1.2 `Node`, a URI naming the node
 *   that faulted, trimmed.
 * - `role`: the SOAP 1.2 `Role` the node was acting in, trimmed.
 * - `detail`: the child elements of the SOAP 1.1 `detail` or SOAP 1.2
 *   `Detail`, empty when there is none.
 *
 * Text is kept as written, including surrounding whitespace.
 *
 * @see {@link fault} for reading a fault from an envelope
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Fault {
  readonly version: Version
  readonly kind: FaultKind
  readonly code: Xml.QName
  readonly subcodes: ReadonlyArray<Xml.QName>
  readonly reason: string
  readonly reasons: ReadonlyArray<FaultReason>
  readonly node: string | undefined
  readonly role: string | undefined
  readonly detail: ReadonlyArray<Xml.Element>
}

/**
 * Options for decoding SOAP envelopes.
 *
 * **Details**
 *
 * - `versions`: the SOAP versions to accept. An envelope of another version
 *   fails with a `VersionMismatch` error. Defaults to both.
 * - `maxTokenSize` and `maxDepth`: the limits of `Xml.decode`.
 * - `maxElementSize`: the limit of `Xml.elements`, applied to each header
 *   block and each Body child. It bounds each element, not the envelope, as
 *   every returned element is kept.
 *
 * Invalid options throw when the decoding effect is created.
 *
 * @stability experimental
 * @category configuration
 * @since 4.2.1
 */
export interface DecodeOptions {
  readonly versions?: ReadonlyArray<Version> | undefined
  readonly maxTokenSize?: number | undefined
  readonly maxDepth?: number | undefined
  readonly maxElementSize?: number | undefined
}

/**
 * Decodes a SOAP envelope from a stream of bytes, such as an HTTP response
 * body.
 *
 * **Details**
 *
 * `charset` is the `charset` parameter of the HTTP Content-Type, quoted or
 * not. Without it, or when it names UTF-8, the bytes are decoded as UTF-8
 * with `Xml.decode`. Any other charset is decoded with a `TextDecoder` and
 * then `Xml.decodeString`, so the encoding named by the XML declaration is
 * ignored. Charset names follow the WHATWG Encoding Standard.
 *
 * The envelope is checked as described in the module documentation while it
 * is decoded, and fails as soon as its structure is invalid. Failures of
 * `stream` are passed through unchanged.
 *
 * **Gotchas**
 *
 * - Without `charset`, bytes in an encoding other than UTF-8 fail with an
 *   `Xml` error, even when the XML declaration names their encoding.
 * - Under the WHATWG Encoding Standard, `ISO-8859-1` and `US-ASCII` are
 *   decoded as windows-1252.
 * - Invalid limits throw when this function is called.
 *
 * **Example** (Decoding a response body)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { SoapEnvelope } from "effect/soap"
 *
 * const body = new TextEncoder().encode(
 *   `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">` +
 *     `<soap:Body><AddResponse xmlns="http://tempuri.org/"><AddResult>5</AddResult></AddResponse></soap:Body>` +
 *     `</soap:Envelope>`
 * )
 *
 * const envelope = await Effect.runPromise(SoapEnvelope.decodeStream(Stream.make(body), { charset: "utf-8" }))
 * envelope.version // => "1.2"
 * envelope.body[0].localName // => "AddResponse"
 * envelope.body[0].namespace // => "http://tempuri.org/"
 * ```
 *
 * @see {@link decodeBytes} for bytes in memory
 * @see {@link decodeString} for text
 * @see {@link fault} for reading a Fault in the decoded Body
 *
 * @stability experimental
 * @category decoding
 * @since 4.2.1
 */
export const decodeStream = <E, R>(
  stream: Stream.Stream<Uint8Array, E, R>,
  options?: DecodeOptions & { readonly charset?: string | undefined }
): Effect.Effect<Envelope, SoapEnvelopeError | E, R> => {
  const versions = checkVersions(options?.versions)
  const xmlOptions = { namespaces: "strict", maxTokenSize: options?.maxTokenSize, maxDepth: options?.maxDepth } as const
  const charset = charsetLabel(options?.charset)
  if (charset instanceof SoapEnvelopeError) return Effect.fail(charset)
  const events = charset === undefined ?
    pipeXml(stream, Xml.decode<E>(xmlOptions)) :
    pipeXml(decodeCharset(stream, charset), Xml.decodeString<E | SoapEnvelopeError>(xmlOptions))
  return decodeEvents(events, versions, options?.maxElementSize)
}

/**
 * Decodes a SOAP envelope from bytes in memory.
 *
 * **Details**
 *
 * Works like `decodeStream` on a single chunk, including the `charset`
 * option.
 *
 * @see {@link decodeStream} for the details and gotchas
 *
 * @stability experimental
 * @category decoding
 * @since 4.2.1
 */
export const decodeBytes = (
  input: Uint8Array,
  options?: DecodeOptions & { readonly charset?: string | undefined }
): Effect.Effect<Envelope, SoapEnvelopeError> => decodeStream(Stream.succeed(input), options)

/**
 * Decodes a SOAP envelope from text.
 *
 * **Details**
 *
 * Works like `decodeStream` with `Xml.decodeString`, so the encoding named by
 * the XML declaration is ignored.
 *
 * **Example** (Decoding a response)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { SoapEnvelope } from "effect/soap"
 *
 * const response = `<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/">
 * <env:Header/>
 * <env:Body><t:status xmlns:t="urn:t">ok</t:status></env:Body>
 * </env:Envelope>`
 *
 * const envelope = await Effect.runPromise(SoapEnvelope.decodeString(response))
 * envelope.header // => []
 * envelope.body[0].children // => ["ok"]
 * ```
 *
 * @see {@link decodeStream} for the details and gotchas
 *
 * @stability experimental
 * @category decoding
 * @since 4.2.1
 */
export const decodeString = (input: string, options?: DecodeOptions): Effect.Effect<Envelope, SoapEnvelopeError> => {
  const versions = checkVersions(options?.versions)
  const events = pipeXml(
    Stream.succeed(input),
    Xml.decodeString({ namespaces: "strict", maxTokenSize: options?.maxTokenSize, maxDepth: options?.maxDepth })
  )
  return decodeEvents(events, versions, options?.maxElementSize)
}

/**
 * Reads the Fault in the Body of an envelope, or `undefined` when there is
 * none.
 *
 * **Details**
 *
 * A Fault is a Body child named `Fault` in the envelope namespace. A SOAP 1.1
 * Fault may have siblings, while a SOAP 1.2 Fault must be the only child of
 * Body. QNames are resolved with `Xml.resolveQName` against the namespaces in
 * scope at the element holding them.
 *
 * **Gotchas**
 *
 * A Fault that cannot be read fails with an `InvalidFault` error rather than
 * returning `undefined`, so a response is never mistaken for a success:
 *
 * - More than one Fault, or a SOAP 1.2 Fault with siblings.
 * - A SOAP 1.1 Fault without one unqualified `faultcode` and `faultstring`,
 *   or a SOAP 1.2 Fault without `Code/Value` or a `Reason/Text`.
 * - A repeated child, such as two `detail` elements.
 * - A code that is not a QName, or whose prefix is not declared.
 *
 * An element in the Body without a `namespace`, `localName` or `namespaces`,
 * as in an envelope built by hand rather than decoded, is a defect.
 *
 * **Example** (Classifying a fault with a dotted code)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { SoapEnvelope } from "effect/soap"
 *
 * const response = `<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/">
 * <SOAP-ENV:Body><SOAP-ENV:Fault>
 * <faultcode>SOAP-ENV:Client.validationError</faultcode>
 * <faultstring>Invalid ID value</faultstring>
 * </SOAP-ENV:Fault></SOAP-ENV:Body>
 * </SOAP-ENV:Envelope>`
 *
 * const fault = await Effect.runPromise(Effect.flatMap(SoapEnvelope.decodeString(response), SoapEnvelope.fault))
 * fault?.kind // => "Sender"
 * fault?.code.localName // => "Client.validationError"
 * fault?.reason // => "Invalid ID value"
 * ```
 *
 * @stability experimental
 * @category decoding
 * @since 4.2.1
 */
export const fault = (envelope: Envelope): Effect.Effect<Fault | undefined, SoapEnvelopeError> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(readFault(envelope))
    } catch (error) {
      if (isSoapEnvelopeError(error)) return Effect.fail(error)
      throw error
    }
  })

/**
 * Returns the header blocks that must be understood by this receiver but are
 * not in `understood`.
 *
 * **When to use**
 *
 * Use when processing a decoded message, to apply the SOAP rule that a
 * receiver must fail with a `MustUnderstand` fault rather than act on a
 * message with a mandatory header block it does not understand.
 *
 * **Details**
 *
 * A header block must be understood when its `mustUnderstand` attribute in
 * the envelope namespace is `"1"` or `"true"`, and it is targeted at this
 * receiver:
 *
 * - SOAP 1.1: it has no `actor`, or the `next` actor
 *   `http://schemas.xmlsoap.org/soap/actor/next`.
 * - SOAP 1.2: it has no `role`, or the `ultimateReceiver` or `next` role in
 *   `http://www.w3.org/2003/05/soap-envelope/role/`. The `none` role is never
 *   targeted.
 *
 * Blocks are matched against `understood` by namespace and local name. Values
 * are trimmed, and an empty actor or role is treated as absent.
 *
 * **Gotchas**
 *
 * Throws when a header block or an element in it has no `namespace`,
 * `localName` or `namespaces`, as in an envelope built by hand rather than
 * decoded.
 *
 * **Example** (Finding a header block that is not understood)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { SoapEnvelope } from "effect/soap"
 *
 * const envelope = await Effect.runPromise(SoapEnvelope.decodeString(
 *   `<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope"><env:Header>` +
 *     `<t:session xmlns:t="urn:t" env:mustUnderstand="true">1</t:session>` +
 *     `<t:trace xmlns:t="urn:t" env:mustUnderstand="true">2</t:trace>` +
 *     `</env:Header><env:Body/></env:Envelope>`
 * ))
 *
 * const missing = SoapEnvelope.mustUnderstand(envelope, [{ namespace: "urn:t", localName: "session" }])
 * missing.map((block) => block.localName) // => ["trace"]
 * ```
 *
 * @stability experimental
 * @category validation
 * @since 4.2.1
 */
export const mustUnderstand = (
  envelope: Envelope,
  understood: ReadonlyArray<Xml.QName>
): Array<Xml.Element> => {
  const namespace = envelopeNamespaces[envelope.version]
  const targeted = envelope.version === "1.1" ? soap11Targets : soap12Targets
  const roleName = envelope.version === "1.1" ? "actor" : "role"
  return namespaced(envelope.header, "mustUnderstand").filter((block) => {
    const flag = Option.getOrUndefined(Xml.attribute(block, namespace, "mustUnderstand"))?.trim()
    if (flag !== "1" && flag !== "true") return false
    const role = Option.getOrUndefined(Xml.attribute(block, namespace, roleName))?.trim()
    if (role !== undefined && role !== "" && (role === noneRole || !targeted.includes(role))) {
      return false
    }
    return !understood.some((name) => name.namespace === block.namespace && name.localName === block.localName)
  })
}

/**
 * Options for encoding SOAP envelopes.
 *
 * **Details**
 *
 * - `version`: the SOAP version, which sets the envelope namespace.
 * - `header`: the header blocks. `Header` is written only when there are any.
 * - `body`: the child elements of `Body`.
 * - `namespaces`: prefixes to declare on `Envelope`, from prefix to namespace
 *   name, with `""` for the default namespace.
 * - `prefix`: the prefix of the `Envelope`, `Header` and `Body` elements, bound
 *   to the envelope namespace on `Envelope`. Defaults to `"soapenv"`.
 * - `declaration`: writes `<?xml version="1.0" encoding="UTF-8"?>` first.
 *   Defaults to `false`.
 *
 * Elements are written with their names and attributes as written, so header
 * blocks and Body children can use `prefix` and the prefixes in `namespaces`
 * without declaring them, for example in `soapenv:mustUnderstand="1"`.
 *
 * @stability experimental
 * @category configuration
 * @since 4.2.1
 */
export interface EncodeOptions {
  readonly version: Version
  readonly header?: ReadonlyArray<Xml.Element> | undefined
  readonly body: ReadonlyArray<Xml.Element>
  readonly namespaces?: Readonly<Record<string, string>> | undefined
  readonly prefix?: string | undefined
  readonly declaration?: boolean | undefined
}

/**
 * Converts an envelope into the `Xml` events that write it.
 *
 * **Details**
 *
 * `Envelope` declares `prefix` and `namespaces`, then contains `Header`, when
 * there are header blocks, and `Body`. Nothing is added between elements.
 *
 * A decoded element, as a header block or Body child or inside one built by
 * hand, also declares the bindings it inherited from its ancestors that are
 * not in scope where it is written, so its names, and qualified names in its
 * text, resolve as where it was decoded. Re-encoding decoded elements can so
 * add declarations, including ones they do not use.
 *
 * **Gotchas**
 *
 * Throws when `prefix` is empty, contains a colon or is `xml` or `xmlns`, or
 * when `namespaces` binds `prefix` to another namespace, binds `xmlns`,
 * binds `xml` or the `xml` namespace other than to each other, or binds a
 * prefix to `""`. Other invalid names fail when the events are written.
 *
 * @see {@link encodeString} for writing the envelope as text
 * @see {@link decodeStream} for the inverse operation
 *
 * @stability experimental
 * @category encoding
 * @since 4.2.1
 */
export const encode = (options: EncodeOptions): Array<Xml.Event> => {
  const prefix = options.prefix ?? defaultPrefix
  const scope = makeScope(options.version, prefix, options.namespaces)
  const attributes: Record<string, string> = {}
  for (const key in scope) attributes[key === "" ? "xmlns" : `xmlns:${key}`] = scope[key]
  const out: Array<Xml.Event> = []
  if (options.declaration === true) out.push({ _tag: "Declaration", version: "1.0", encoding: "UTF-8" })
  out.push({ _tag: "StartElement", name: `${prefix}:Envelope`, attributes })
  if (options.header !== undefined && options.header.length > 0) {
    out.push({ _tag: "StartElement", name: `${prefix}:Header`, attributes: emptyAttributes })
    for (const block of options.header) appendEvents(out, declareInherited(block, scope))
    out.push({ _tag: "EndElement", name: `${prefix}:Header` })
  }
  out.push({ _tag: "StartElement", name: `${prefix}:Body`, attributes: emptyAttributes })
  for (const child of options.body) appendEvents(out, declareInherited(child, scope))
  out.push({ _tag: "EndElement", name: `${prefix}:Body` }, { _tag: "EndElement", name: `${prefix}:Envelope` })
  return out
}

/**
 * Writes an envelope as XML text.
 *
 * **Details**
 *
 * Writes the events of `encode` with `Xml.encodeString`. Names or text that
 * cannot be written fail with an `Xml` error.
 *
 * **Gotchas**
 *
 * Invalid options, which make `encode` throw, are defects.
 *
 * **Example** (Writing a request)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { SoapEnvelope } from "effect/soap"
 *
 * const xml = await Effect.runPromise(SoapEnvelope.encodeString({
 *   version: "1.1",
 *   namespaces: { o: "urn:example:orders" },
 *   body: [{ name: "o:GetOrders", attributes: { "o:version": "2" }, children: [] }]
 * }))
 * xml // => '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:o="urn:example:orders"><soapenv:Body><o:GetOrders o:version="2"></o:GetOrders></soapenv:Body></soapenv:Envelope>'
 * ```
 *
 * @see {@link encodeBytes} for UTF-8 bytes
 * @see {@link decodeString} for the inverse operation
 *
 * @stability experimental
 * @category encoding
 * @since 4.2.1
 */
export const encodeString = (options: EncodeOptions): Effect.Effect<string, SoapEnvelopeError> =>
  Effect.suspend(() =>
    Stream.fromIterable(encode(options)).pipe(
      Stream.pipeThroughChannel(Xml.encodeString()),
      Stream.mkString,
      Effect.mapError(fromXmlError)
    )
  )

/**
 * Writes an envelope as UTF-8 bytes.
 *
 * **Details**
 *
 * Works like `encodeString`, encoding the text as UTF-8.
 *
 * @see {@link encodeString} for the details
 * @see {@link httpHeaders} for the headers to send the bytes with
 *
 * @stability experimental
 * @category encoding
 * @since 4.2.1
 */
export const encodeBytes = (options: EncodeOptions): Effect.Effect<Uint8Array, SoapEnvelopeError> =>
  Effect.map(encodeString(options), (xml) => textEncoder.encode(xml))

/**
 * Returns the Content-Type and other HTTP request headers of a SOAP version's
 * HTTP binding.
 *
 * **Details**
 *
 * `headers` holds the headers other than Content-Type, so `contentType` can be
 * passed to a request body.
 *
 * - SOAP 1.1: `text/xml; charset=utf-8`, and a `SOAPAction` header holding
 *   `action` in quotes, or `""` without one.
 * - SOAP 1.2: `application/soap+xml; charset=utf-8`, with an `action`
 *   parameter when there is an `action`, and no other headers.
 *
 * Quotes and backslashes in `action` are escaped.
 *
 * **Gotchas**
 *
 * Throws when `action` contains a character other than visible ASCII, such as
 * a space or a control character, as a URI does not, or, in SOAP 1.2, when it
 * is empty or not an absolute URI. A SOAP 1.1 action can be empty.
 *
 * **Example** (Headers for each version)
 *
 * ```ts import.meta.vitest
 * import { SoapEnvelope } from "effect/soap"
 *
 * SoapEnvelope.httpHeaders("1.1") // => { contentType: "text/xml; charset=utf-8", headers: { SOAPAction: '""' } }
 * SoapEnvelope.httpHeaders("1.2", "http://tempuri.org/Add").contentType // => 'application/soap+xml; charset=utf-8; action="http://tempuri.org/Add"'
 * ```
 *
 * @see {@link encodeBytes} for the request body
 *
 * @stability experimental
 * @category protocols
 * @since 4.2.1
 */
export const httpHeaders = (version: Version, action?: string | undefined): {
  readonly contentType: string
  readonly headers: Readonly<Record<string, string>>
} => {
  if (action !== undefined) {
    if (!visibleAscii.test(action)) {
      throw new Error(`SoapEnvelope: action ${JSON.stringify(action)} contains a character other than visible ASCII`)
    }
    if (version === "1.2" && !absoluteUri.test(action)) {
      throw new Error(`SoapEnvelope: SOAP 1.2 action ${JSON.stringify(action)} is not an absolute URI`)
    }
  }
  return version === "1.1" ?
    { contentType: "text/xml; charset=utf-8", headers: { SOAPAction: quote(action ?? "") } } :
    {
      contentType: action === undefined ?
        "application/soap+xml; charset=utf-8" :
        `application/soap+xml; charset=utf-8; action=${quote(action)}`,
      headers: {}
    }
}

const defaultPrefix = "soapenv"

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace"
const XMLNS_NAMESPACE = "http://www.w3.org/2000/xmlns/"

const soap11Targets: ReadonlyArray<string> = ["http://schemas.xmlsoap.org/soap/actor/next"]
const noneRole = "http://www.w3.org/2003/05/soap-envelope/role/none"
const soap12Targets: ReadonlyArray<string> = [
  "http://www.w3.org/2003/05/soap-envelope/role/ultimateReceiver",
  "http://www.w3.org/2003/05/soap-envelope/role/next"
]

const allVersions: ReadonlyArray<Version> = ["1.1", "1.2"]

// Each header block and Body child, and each child of an element after Body
const blockPath = ["*", "*", "*"]

const emptyAttributes: Readonly<Record<string, string>> = Object.freeze({})

const textEncoder = new TextEncoder()
const streamOptions = { stream: true }
const whitespace = /^[ \t\n\r]*$/
const absoluteUri = /^[A-Za-z][A-Za-z0-9+.-]*:/
const visibleAscii = /^[!-~]*$/

const fromXmlError = (error: Xml.XmlError): SoapEnvelopeError =>
  new SoapEnvelopeError({ kind: "Xml", message: error.message, cause: error })

const invalidEnvelope = (message: string): SoapEnvelopeError =>
  new SoapEnvelopeError({ kind: "InvalidEnvelope", message })

const invalidFault = (message: string): SoapEnvelopeError => new SoapEnvelopeError({ kind: "InvalidFault", message })

const checkVersions = (versions: ReadonlyArray<Version> | undefined): ReadonlyArray<Version> => {
  if (versions === undefined) return allVersions
  if (versions.length === 0) throw new Error("SoapEnvelope: versions must not be empty")
  return versions
}

// Pipes a stream through an `Xml` channel, turning its `XmlError`s into
// `SoapEnvelopeError`s. Failures of the stream bypass the channel, so they are
// never mistaken for its errors.
const pipeXml = <A, B, E, R>(
  stream: Stream.Stream<A, E, R>,
  channel: Channel.Channel<
    Arr.NonEmptyReadonlyArray<B>,
    Xml.XmlError | E,
    unknown,
    Arr.NonEmptyReadonlyArray<A>,
    E,
    unknown
  >
): Stream.Stream<B, E | SoapEnvelopeError, R> =>
  Stream.pipeThroughChannelOrFail(
    stream,
    Channel.mapError(channel, (error) => Xml.isXmlError(error) ? fromXmlError(error) : error)
  )

// Returns the label to decode with a `TextDecoder`, or `undefined` for UTF-8
const charsetLabel = (charset: string | undefined): string | undefined | SoapEnvelopeError => {
  if (charset === undefined) return undefined
  let label = charset.trim()
  if (label.length >= 2 && label.startsWith("\"") && label.endsWith("\"")) label = label.slice(1, -1)
  try {
    return new TextDecoder(label).encoding === "utf-8" ? undefined : label
  } catch (cause) {
    return new SoapEnvelopeError({ kind: "Charset", message: `unsupported charset ${JSON.stringify(charset)}`, cause })
  }
}

const decodeCharset = <E, R>(
  stream: Stream.Stream<Uint8Array, E, R>,
  label: string
): Stream.Stream<string, E | SoapEnvelopeError, R> =>
  Stream.suspend(() => {
    const decoder = new TextDecoder(label, { fatal: true })
    const decode = (bytes: Uint8Array | undefined): Effect.Effect<string, SoapEnvelopeError> => {
      try {
        return Effect.succeed(bytes === undefined ? decoder.decode() : decoder.decode(bytes, streamOptions))
      } catch (cause) {
        return Effect.fail(
          new SoapEnvelopeError({ kind: "Charset", message: `invalid ${decoder.encoding} bytes`, cause })
        )
      }
    }
    return Stream.concat(Stream.mapEffect(stream, decode), Stream.fromEffect(Effect.suspend(() => decode(undefined))))
  })

const decodeEvents = <E, R>(
  events: Stream.Stream<Xml.Event, E, R>,
  versions: ReadonlyArray<Version>,
  maxElementSize: number | undefined
): Effect.Effect<Envelope, E | SoapEnvelopeError, R> => {
  const blocks = Xml.elements<E | SoapEnvelopeError>(blockPath, { maxElementSize })
  return Effect.suspend(() => {
    const checker = new EnvelopeChecker(versions)
    return events.pipe(
      Stream.mapAccumArrayEffect(() => checker, (checker, chunk) => {
        let kept: Array<Xml.Event> | undefined
        for (let i = 0; i < chunk.length; i++) {
          const error = checker.push(chunk[i])
          if (error !== undefined) return Effect.fail(error)
          if (checker.skip) kept ??= chunk.slice(0, i)
          else if (kept !== undefined) kept.push(chunk[i])
        }
        return Effect.succeed([checker, kept ?? chunk] as const)
      }),
      (checked) => pipeXml(checked, blocks),
      Stream.runCollect,
      Effect.map((elements) => checker.envelope(elements))
    )
  })
}

// The children of Envelope
const NONE = 0
const HEADER = 1
const BODY = 2
const TRAILER = 3

// Checks the structure of an envelope as its events arrive, and counts the
// header blocks and Body children so that the elements collected at
// `blockPath` can be split between them
class EnvelopeChecker {
  private readonly versions: ReadonlyArray<Version>
  private version: Version | undefined
  private namespace = ""
  private depth = 0
  // The last of Header and Body seen, and the open child of Envelope
  private last = NONE
  private open = NONE
  // The target of a processing instruction before the root
  private instruction: string | undefined
  private headerBlocks = 0
  private bodyElements = 0
  // Whether the last event is inside an element after Body, whose contents
  // are not collected
  skip = false

  constructor(versions: ReadonlyArray<Version>) {
    this.versions = versions
  }

  push(event: Xml.Event): SoapEnvelopeError | undefined {
    this.skip = this.open === TRAILER && (event._tag === "EndElement" ? this.depth > 2 : this.depth >= 2)
    switch (event._tag) {
      case "Doctype":
        return invalidEnvelope(`a SOAP message must not have a DOCTYPE, found <!DOCTYPE ${event.name}>`)
      case "ProcessingInstruction": {
        if (this.version === undefined) {
          this.instruction ??= event.target
          return undefined
        }
        return this.version === "1.2" ? processingInstruction(event.target) : undefined
      }
      case "StartElement": {
        const depth = this.depth++
        if (depth === 0) return this.root(event)
        if (depth === 1) return this.child(event)
        if (depth === 2) {
          if (this.open === HEADER) this.headerBlocks++
          else if (this.open === BODY) this.bodyElements++
        }
        return undefined
      }
      case "EndElement": {
        const depth = --this.depth
        if (depth === 1) this.open = NONE
        else if (depth === 0 && this.last !== BODY) return invalidEnvelope("SOAP Envelope has no Body")
        return undefined
      }
      case "Text": {
        if (this.depth <= 2 && this.open !== TRAILER && !whitespace.test(event.text)) {
          const parent = this.open === HEADER ? "Header" : this.open === BODY ? "Body" : "Envelope"
          return invalidEnvelope(`SOAP ${parent} must contain only elements, found text`)
        }
        return undefined
      }
    }
    return undefined
  }

  envelope(elements: ReadonlyArray<Xml.Element>): Envelope {
    return {
      version: this.version as Version,
      header: elements.slice(0, this.headerBlocks),
      body: elements.slice(this.headerBlocks, this.headerBlocks + this.bodyElements)
    }
  }

  private root(event: Xml.StartElement): SoapEnvelopeError | undefined {
    const namespace = event.namespace
    if (event.localName !== "Envelope") {
      return new SoapEnvelopeError({
        kind: "NotEnvelope",
        namespace,
        message: `expected a SOAP Envelope, found <${event.name}>`
      })
    }
    const version = namespace === envelopeNamespaces["1.1"] ?
      "1.1" :
      namespace === envelopeNamespaces["1.2"] ?
      "1.2" :
      undefined
    if (version === undefined || !this.versions.includes(version)) {
      return new SoapEnvelopeError({
        kind: "VersionMismatch",
        namespace,
        message: version !== undefined ?
          `expected a SOAP ${this.versions.join(" or ")} Envelope, found SOAP ${version}` :
          namespace === "" ?
          "SOAP Envelope has no namespace" :
          `SOAP Envelope namespace ${JSON.stringify(namespace)} is not supported`
      })
    }
    this.version = version
    this.namespace = envelopeNamespaces[version]
    return version === "1.2" && this.instruction !== undefined ? processingInstruction(this.instruction) : undefined
  }

  private child(event: Xml.StartElement): SoapEnvelopeError | undefined {
    const inEnvelope = event.namespace === this.namespace
    if (inEnvelope && event.localName === "Header" && this.last === NONE) {
      this.last = this.open = HEADER
      return undefined
    }
    if (inEnvelope && event.localName === "Body" && this.last !== BODY) {
      this.last = this.open = BODY
      return undefined
    }
    if (this.last === BODY && this.version === "1.1" && !inEnvelope) {
      this.open = TRAILER
      return undefined
    }
    return invalidEnvelope(
      this.last === BODY ?
        `unexpected <${event.name}> after the SOAP Body` :
        `expected ${this.last === NONE ? "a SOAP Header or Body" : "the SOAP Body"}, found <${event.name}>`
    )
  }
}

const processingInstruction = (target: string): SoapEnvelopeError =>
  invalidEnvelope(`a SOAP 1.2 message must not contain processing instructions, found <?${target}?>`)

// An element collected from events decoded with `namespaces: "strict"`, as
// every element of a decoded envelope is
interface NamespacedElement extends Xml.Element {
  readonly namespace: string
  readonly localName: string
  readonly namespaces: Xml.Namespaces
  readonly children: ReadonlyArray<NamespacedElement | string>
}

// An envelope can also be built by hand, so its elements are checked, with
// their descendants, before they are read by namespace
const namespaced = (elements: ReadonlyArray<Xml.Element>, caller: string): ReadonlyArray<NamespacedElement> => {
  const pending = elements.slice()
  for (let element = pending.pop(); element !== undefined; element = pending.pop()) {
    if (element.namespace === undefined || element.localName === undefined || element.namespaces === undefined) {
      throw new Error(
        `SoapEnvelope.${caller}: element <${element.name}> has no namespaces: decode the envelope with SoapEnvelope.decodeStream, decodeBytes or decodeString`
      )
    }
    for (const child of element.children) {
      if (typeof child !== "string") pending.push(child)
    }
  }
  return elements as ReadonlyArray<NamespacedElement>
}

const readFault = (envelope: Envelope): Fault | undefined => {
  const namespace = envelopeNamespaces[envelope.version]
  let found: NamespacedElement | undefined
  for (const child of namespaced(envelope.body, "fault")) {
    if (child.namespace === namespace && child.localName === "Fault") {
      if (found !== undefined) throw invalidFault("SOAP Body has more than one Fault")
      found = child
    }
  }
  if (found === undefined) return undefined
  if (envelope.version === "1.1") return readFault11(found)
  if (envelope.body.length > 1) throw invalidFault("a SOAP 1.2 Fault must be the only child of Body")
  return readFault12(found, namespace)
}

const readFault11 = (element: NamespacedElement): Fault => {
  const code = readQName(requiredChild(element, "", "faultcode", "unqualified faultcode"), "faultcode")
  const faultstring = requiredChild(element, "", "faultstring", "unqualified faultstring")
  const reason = textOf(faultstring)
  const actor = optionalChild(element, "", "faultactor", "unqualified faultactor")
  const detail = optionalChild(element, "", "detail", "unqualified detail")
  return {
    version: "1.1",
    kind: kindOf(code, "1.1"),
    code,
    subcodes: [],
    reason,
    reasons: [{ lang: langOf(faultstring), text: reason }],
    node: actor === undefined ? undefined : textOf(actor).trim(),
    role: undefined,
    detail: detail === undefined ? [] : childElements(detail)
  }
}

const readFault12 = (element: NamespacedElement, namespace: string): Fault => {
  const codeElement = requiredChild(element, namespace, "Code", "Code")
  const code = readQName(requiredChild(codeElement, namespace, "Value", "Code/Value"), "Code/Value")
  const subcodes: Array<Xml.QName> = []
  let subcode = optionalChild(codeElement, namespace, "Subcode", "Code/Subcode")
  while (subcode !== undefined) {
    subcodes.push(readQName(requiredChild(subcode, namespace, "Value", "Subcode/Value"), "Subcode/Value"))
    subcode = optionalChild(subcode, namespace, "Subcode", "Subcode/Subcode")
  }
  const reasons = childElements(requiredChild(element, namespace, "Reason", "Reason"))
    .filter((text) => text.namespace === namespace && text.localName === "Text")
    .map((text): FaultReason => ({ lang: langOf(text), text: textOf(text) }))
  if (reasons.length === 0) throw invalidFault("SOAP 1.2 Fault has no Reason/Text")
  const node = optionalChild(element, namespace, "Node", "Node")
  const role = optionalChild(element, namespace, "Role", "Role")
  const detail = optionalChild(element, namespace, "Detail", "Detail")
  return {
    version: "1.2",
    kind: kindOf(code, "1.2"),
    code,
    subcodes,
    reason: reasons[0].text,
    reasons,
    node: node === undefined ? undefined : textOf(node).trim(),
    role: role === undefined ? undefined : textOf(role).trim(),
    detail: detail === undefined ? [] : childElements(detail)
  }
}

const childElements = (element: NamespacedElement): Array<NamespacedElement> =>
  element.children.filter((child): child is NamespacedElement => typeof child !== "string")

const optionalChild = (
  element: NamespacedElement,
  namespace: string,
  localName: string,
  label: string
): NamespacedElement | undefined => {
  let found: NamespacedElement | undefined
  for (const child of element.children) {
    if (typeof child !== "string" && child.namespace === namespace && child.localName === localName) {
      if (found !== undefined) throw invalidFault(`SOAP Fault has more than one ${label}`)
      found = child
    }
  }
  return found
}

const requiredChild = (
  element: NamespacedElement,
  namespace: string,
  localName: string,
  label: string
): NamespacedElement => {
  const found = optionalChild(element, namespace, localName, label)
  if (found === undefined) throw invalidFault(`SOAP Fault has no ${label}`)
  return found
}

const langOf = (element: Xml.Element): string | undefined => {
  const lang = Option.getOrUndefined(Xml.attribute(element, XML_NAMESPACE, "lang"))
  return lang === "" ? undefined : lang
}

const textOf = (element: Xml.Element): string => {
  let text = ""
  for (const child of element.children) text += typeof child === "string" ? child : textOf(child)
  return text
}

const readQName = (element: NamespacedElement, label: string): Xml.QName => {
  const value = textOf(element)
  const name = Option.getOrUndefined(Xml.resolveQName(element, value))
  if (name === undefined) {
    throw invalidFault(
      `SOAP Fault ${label} ${JSON.stringify(value.trim())} is not a qualified name with a declared prefix`
    )
  }
  return name
}

const kindOf = (code: Xml.QName, version: Version): FaultKind => {
  const soap11 = version === "1.1"
  if (code.namespace !== envelopeNamespaces[version] && !(soap11 && code.namespace === "")) return "Other"
  const dot = soap11 ? code.localName.indexOf(".") : -1
  switch (dot === -1 ? code.localName : code.localName.slice(0, dot)) {
    case "Client":
      return soap11 ? "Sender" : "Other"
    case "Server":
      return soap11 ? "Receiver" : "Other"
    case "Sender":
      return soap11 ? "Other" : "Sender"
    case "Receiver":
      return soap11 ? "Other" : "Receiver"
    case "DataEncodingUnknown":
      return soap11 ? "Other" : "DataEncodingUnknown"
    case "MustUnderstand":
      return "MustUnderstand"
    case "VersionMismatch":
      return "VersionMismatch"
    default:
      return "Other"
  }
}

// The prefixes in scope on Envelope, from prefix to namespace name, starting
// with `prefix`. The map inherits nothing, so any prefix is an own key.
const makeScope = (
  version: Version,
  prefix: string,
  namespaces: Readonly<Record<string, string>> | undefined
): Record<string, string> => {
  const namespace = envelopeNamespaces[version]
  if (prefix.length === 0 || prefix.includes(":") || prefix === "xml" || prefix === "xmlns") {
    throw new Error(`SoapEnvelope: invalid envelope prefix ${JSON.stringify(prefix)}`)
  }
  const scope: Record<string, string> = Object.create(null)
  scope[prefix] = namespace
  if (namespaces === undefined) return scope
  for (const key of Object.keys(namespaces)) {
    const uri = namespaces[key]
    if (key === "xml" && uri === XML_NAMESPACE) continue
    if (
      key === "xml" || key === "xmlns" || key.includes(":") || uri === XML_NAMESPACE || uri === XMLNS_NAMESPACE ||
      (uri === "" && key !== "")
    ) {
      throw new Error(`SoapEnvelope: cannot bind prefix ${JSON.stringify(key)} to ${JSON.stringify(uri)}`)
    }
    if (key === prefix && uri !== namespace) {
      throw new Error(`SoapEnvelope: prefix ${JSON.stringify(key)} is the envelope prefix`)
    }
    scope[key] = uri
  }
  return scope
}

// Declares on a decoded element the bindings it inherited that are not those
// of `scope`, the prefixes in scope where it is written
const withInherited = (element: Xml.Element, scope: Readonly<Record<string, string>>): Xml.Element => {
  if (element.namespaces === undefined) return element
  let attributes: Record<string, string> | undefined
  const seen = new Set<string>()
  for (let link: Xml.Namespaces | undefined = element.namespaces; link !== undefined; link = link.parent) {
    for (const key in link.declarations) {
      if (seen.has(key)) continue
      seen.add(key)
      const name = key === "" ? "xmlns" : `xmlns:${key}`
      const uri = link.declarations[key]
      if (Object.hasOwn(element.attributes, name) || inScope(scope, key) === uri) continue
      attributes ??= { ...element.attributes }
      attributes[name] = uri
    }
  }
  if (!seen.has("") && inScope(scope, "") !== "" && !Object.hasOwn(element.attributes, "xmlns")) {
    attributes ??= { ...element.attributes }
    attributes.xmlns = ""
  }
  return attributes === undefined ? element : { ...element, attributes }
}

// Declares the inherited bindings on each decoded element of a tree written
// where `scope` is in scope. A decoded element's subtree was decoded with it,
// so only the elements built by hand above it are searched.
const declareInherited = (element: Xml.Element, scope: Readonly<Record<string, string>>): Xml.Element => {
  if (element.namespaces !== undefined) return withInherited(element, scope)
  let inner = scope
  for (const name in element.attributes) {
    if (!Object.hasOwn(element.attributes, name)) continue
    const prefix = name === "xmlns" ? "" : name.startsWith("xmlns:") ? name.slice(6) : undefined
    if (prefix === undefined) continue
    if (inner === scope) inner = Object.assign(Object.create(null), scope)
    ;(inner as Record<string, string>)[prefix] = element.attributes[name]
  }
  let children: Array<Xml.Element | string> | undefined
  for (let i = 0; i < element.children.length; i++) {
    const child = element.children[i]
    const next = typeof child === "string" ? child : declareInherited(child, inner)
    if (next !== child && children === undefined) children = element.children.slice(0, i)
    if (children !== undefined) children.push(next)
  }
  return children === undefined ? element : { ...element, children }
}

const inScope = (scope: Readonly<Record<string, string>>, prefix: string): string | undefined =>
  Object.hasOwn(scope, prefix) ? scope[prefix] : prefix === "" ? "" : undefined

const appendEvents = (out: Array<Xml.Event>, tree: Xml.Element): void => {
  for (const event of Xml.toEvents(tree)) out.push(event)
}

const quote = (value: string): string => `"${value.replace(/["\\]/g, "\\$&")}"`
