/**
 * Typed SOAP operations for `SoapService` and `SoapClient.make`, written by
 * hand or generated from a WSDL, and the annotations that map their Schemas
 * to XML elements.
 *
 * An operation pairs the request and response body elements with Schemas
 * annotated by `Soap.element`, and lists the faults it declares and the
 * header blocks it accepts. The client encodes the input as the single child
 * of the SOAP Body and decodes the response Body the same way, which is the
 * document/literal style that the WS-I Basic Profile requires.
 *
 * Schemas stay ordinary Schemas. Structs, classes, arrays, optional and
 * nullable fields, unions, `Schema.suspend` and transformations work as usual,
 * and a few annotations say where a field goes in the XML. The mapping follows
 * XML Schema (XSD) as used by document/literal services:
 *
 * - A struct or class is a complex type. Each field is a child element named
 *   after its key, in the namespace of the element the struct is encoded as
 *   (`elementFormDefault="qualified"`). Fields are written in declaration
 *   order and read in any order.
 * - `Soap.attribute` maps a field to an attribute, which is in no namespace
 *   unless the field or the struct's `Soap.form` says otherwise, and
 *   `Soap.text` maps a field to the element's own character data (simple
 *   content). `Soap.child` renames a child element or puts it in another
 *   namespace.
 * - `Schema.Array` and `Schema.NonEmptyArray` fields are repeated child
 *   elements. Optional fields are absent elements, and nullable fields are
 *   elements with `xsi:nil="true"`.
 * - Strings are written as they are. Numbers, booleans and bigints use the XSD
 *   lexical forms, and their whitespace is collapsed when reading. A schema
 *   whose encoded form is a string, such as `Schema.NumberFromString` or the
 *   `Xsd` datatypes, uses that string.
 * - A union of structs is a choice between their elements, which `Soap.child`
 *   or `Soap.element` name, and `Xsd.Any` keeps elements that no other field
 *   reads.
 * - A literal field with a constructor default and no annotation, such as the
 *   `_tag` of `Schema.TaggedStruct` and `Schema.TaggedClass`, is not written,
 *   and decoding supplies it.
 *
 * Unknown child elements and attributes are ignored when decoding.
 * Unsupported schemas, such as records or tuples, throw when the client is
 * made.
 *
 * **Gotchas**
 *
 * - Child elements take the namespace of the element they are in, not of the
 *   type they come from. A struct defined in another namespace, used as a
 *   field, needs `Soap.child({ namespace })` on each of its fields.
 * - `Schema.Date` reads a value without a time zone, as in
 *   `2024-01-01T10:00:00`, in the host's time zone. Use `Xsd.DateTime` for
 *   `xs:dateTime`.
 * - `xsi:type` is ignored when decoding and never written: the Schema alone
 *   decides how an element is read.
 * - An empty element is the empty string, so `<qty/>` for an optional number
 *   fails to decode rather than reading as absent.
 * - Attributes and text cannot be nullable, as only elements have
 *   `xsi:nil`: make them optional instead.
 *
 * @stability experimental
 * @since 4.2.1
 */
import type * as Xml from "../encoding/Xml.ts"
import { type Pipeable, pipeArguments } from "../Pipeable.ts"
import { hasProperty } from "../Predicate.ts"
import * as Schema from "../Schema.ts"
import {
  checkName,
  elementKey,
  type FieldAnnotation,
  fieldKey,
  type FormAnnotation,
  formKey
} from "./internal/xmlSchema.ts"
import type { SoapClientError } from "./SoapClientError.ts"
import type * as SoapMiddleware from "./SoapMiddleware.ts"

const TypeId = "~effect/soap/Soap"

/**
 * A SOAP operation: the Schemas of its request and response body elements,
 * the faults it declares, its header blocks and its middleware.
 *
 * **Details**
 *
 * - `input` and `output` are the Schemas of the Body's child element, each
 *   annotated with `Soap.element`. An operation without a response,
 *   such as a one-way operation, has `Schema.Void` as its `output`.
 * - `faults` lists the Schemas of the fault detail elements the operation
 *   declares. A fault whose detail matches one of them fails the client call
 *   with the decoded detail; any other fault fails with a
 *   `SoapClientError`.
 * - `headers` maps keys to the Schemas of header blocks the caller can send,
 *   each annotated with `Soap.element`.
 * - `action` is sent as the SOAP action: the `SOAPAction` HTTP header for
 *   SOAP 1.1 and the `action` media type parameter for SOAP 1.2.
 *
 * @stability experimental
 * @category models
 * @since 4.2.1
 */
export interface Operation<
  out Name extends string,
  out Input extends Schema.Top,
  out Output extends Schema.Top,
  out Faults extends Schema.Top = never,
  out Headers extends Schema.Struct.Fields = {},
  out Middleware = never
> extends Pipeable {
  readonly [TypeId]: typeof TypeId
  readonly name: Name
  readonly action: string | undefined
  readonly input: Input
  readonly output: Output
  readonly faults: ReadonlyArray<Faults>
  readonly headers: Headers
  /** Middleware attached to this operation, outermost first. */
  readonly middlewares: ReadonlyArray<SoapMiddleware.AnyService>
  readonly "~middleware"?: Middleware
  /**
   * Returns a copy of this operation with `middleware` attached. Operation
   * middleware runs inside any service middleware; within the operation,
   * middleware run in the order they were attached.
   */
  middleware<M extends SoapMiddleware.AnyService>(
    middleware: M
  ): Operation<Name, Input, Output, Faults, Headers, Middleware | M>
}

/**
 * Any operation, with its type parameters erased.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Any = Operation<string, Schema.Top, Schema.Top, any, any, any>

/**
 * Extracts the union of middleware attached to an operation.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Middleware<Op> = Op extends Operation<any, any, any, any, any, infer M> ? M : never

/**
 * The decoded input type of an operation, which is what a client method
 * takes.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Input<Op extends Any> = Op["input"]["Type"]

/**
 * The decoded output type of an operation, which is what a client method
 * succeeds with.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Output<Op extends Any> = Op["output"]["Type"]

/**
 * The union of the decoded fault details an operation declares.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Fault<Op extends Any> = Op["faults"][number]["Type"]

/**
 * The header blocks a client method accepts, each optional.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Headers<Op extends Any> = {
  readonly [K in keyof Op["headers"]]?: Op["headers"][K]["Type"]
}

/**
 * The error type of a client method for an operation: its declared faults,
 * `SoapClientError`, and the errors of every attached middleware.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Error<Op extends Any> = Fault<Op> | SoapClientError | SoapMiddleware.Error<Middleware<Op>>

/**
 * The services a client method for an operation requires: the Schemas'
 * encoding and decoding services plus the requirements of every attached
 * middleware.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type Services<Op extends Any> =
  | Op["input"]["EncodingServices"]
  | Op["output"]["DecodingServices"]
  | Op["faults"][number]["DecodingServices"]
  | { readonly [K in keyof Op["headers"]]: Op["headers"][K]["EncodingServices"] }[keyof Op["headers"]]
  | SoapMiddleware.Requires<Middleware<Op>>

/**
 * The type of an operation after attaching middleware `M`.
 *
 * @stability experimental
 * @category utility types
 * @since 4.2.1
 */
export type AddMiddleware<Op, M> = Op extends Operation<infer N, infer I, infer O, infer F, infer H, infer Old>
  ? Operation<N, I, O, F, H, Old | M>
  : never

/**
 * Tests whether a value is an {@link Operation}.
 *
 * @stability experimental
 * @category guards
 * @since 4.2.1
 */
export const isOperation = (u: unknown): u is Any => hasProperty(u, TypeId)

const Proto = {
  [TypeId]: TypeId,
  pipe() {
    return pipeArguments(this, arguments)
  },
  middleware(this: Any, middleware: SoapMiddleware.AnyService) {
    return makeProto({ ...this, middlewares: [...this.middlewares, middleware] })
  }
}

const makeProto = (fields: Omit<Any, typeof TypeId | "pipe" | "middleware">): Any =>
  Object.assign(Object.create(Proto), fields)

/**
 * Defines a document/literal SOAP operation.
 *
 * **Details**
 *
 * `input`, `output`, each fault and each header Schema must be annotated with
 * `Soap.element`, which names the element on the wire; `SoapClient.make`
 * checks this. Omit `output` for an operation without a response.
 *
 * **Example** (Looking up an order)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Soap } from "effect/soap"
 *
 * const orders = "urn:example:orders"
 *
 * const LookupOrder = Soap.operation("lookupOrder", {
 *   input: Schema.Struct({ customer: Schema.String, orderNumber: Schema.String }).pipe(
 *     Soap.element(orders, "lookupOrder")
 *   ),
 *   output: Schema.Struct({ shipped: Schema.Boolean, name: Schema.optional(Schema.String) }).pipe(
 *     Soap.element(orders, "lookupOrderResponse")
 *   )
 * })
 *
 * LookupOrder.name // => "lookupOrder"
 * LookupOrder.faults // => []
 * ```
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.1
 */
export const operation = <
  const Name extends string,
  Input extends Schema.Top,
  Output extends Schema.Top = typeof Schema.Void,
  const Faults extends ReadonlyArray<Schema.Top> = readonly [],
  const Headers extends Schema.Struct.Fields = {}
>(
  name: Name,
  options: {
    readonly action?: string | undefined
    readonly input: Input
    readonly output?: Output | undefined
    readonly faults?: Faults | undefined
    readonly headers?: Headers | undefined
  }
): Operation<Name, Input, Output, Faults[number], Headers> =>
  makeProto({
    name,
    action: options.action,
    input: options.input,
    output: options.output ?? Schema.Void,
    faults: options.faults ?? [],
    headers: options.headers ?? {},
    middlewares: []
  }) as Operation<Name, Input, Output, Faults[number], Headers>

/**
 * Names the element a schema is encoded as when it is a root, such as a SOAP
 * body, a header block or a fault detail.
 *
 * **Details**
 *
 * The name is a namespace and a local name. A struct's child elements are in
 * the same namespace by default. Decoding checks that the element it reads has
 * this name, and encoding needs it to name the element it writes. The name is
 * also found on the schemas a schema is encoded through, so a `Schema.Class`
 * built from an annotated struct has the name of the struct.
 *
 * A field is named by its key or by `child`, not by the `element` annotation
 * of its schema. A member of a union of structs can be named by either.
 *
 * **Example** (Naming a SOAP body element)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Soap } from "effect/soap"
 *
 * const LookupOrder = Schema.Struct({
 *   customer: Schema.String,
 *   orderNumber: Schema.String
 * }).pipe(Soap.element("urn:example:orders", "lookupOrder"))
 * ```
 *
 * @stability experimental
 * @category annotations
 * @since 4.2.1
 */
export const element = (namespace: string, localName: string) => {
  checkName(localName, `Soap.element(${JSON.stringify(namespace)}, ${JSON.stringify(localName)})`)
  const name: Xml.QName = { namespace, localName }
  return <S extends Schema.Top>(self: S): S["Rebuild"] => self.annotate({ [elementKey]: name })
}

/**
 * Maps a struct field to an attribute of the struct's element.
 *
 * **Details**
 *
 * The attribute is named after the field's key unless `name` is given. It is
 * in no namespace, unless `namespace` is given or the struct's `form` makes
 * attributes qualified, in which case it is in the namespace of the struct's
 * element. The field must be a simple value, such as a string, number or
 * literal, and can be optional.
 *
 * **Example** (Mapping an ID with a type attribute)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Soap } from "effect/soap"
 *
 * const o = "urn:example:orders"
 *
 * // <o:ID o:type="OrderId">O-1</o:ID> is { type: "OrderId", value: "O-1" }
 * const ID = Schema.Struct({
 *   type: Schema.String.pipe(Soap.attribute({ namespace: o })),
 *   value: Schema.String.pipe(Soap.text())
 * }).pipe(Soap.element(o, "ID"))
 * ```
 *
 * @see {@link text} for the element's character data
 * @see {@link form} for qualifying the attributes of a struct
 *
 * @stability experimental
 * @category annotations
 * @since 4.2.1
 */
export const attribute = (options?: {
  readonly name?: string | undefined
  readonly namespace?: string | undefined
}) => {
  if (options?.name !== undefined) checkName(options.name, "Soap.attribute")
  const annotation: FieldAnnotation = { kind: "attribute", name: options?.name, namespace: options?.namespace }
  return <S extends Schema.Top>(self: S): S["Rebuild"] => self.annotate({ [fieldKey]: annotation })
}

/**
 * Maps a struct field to the character data of the struct's element, its
 * simple content.
 *
 * **Details**
 *
 * The field must be a simple value. A struct can have one text field, and its
 * other fields must be attributes, as in XSD simple content extensions such as
 * `<o:ID o:type="OrderId">O-1</o:ID>`. An optional text field is absent
 * when the element has no character data.
 *
 * @see {@link attribute} for the attributes next to the text
 *
 * @stability experimental
 * @category annotations
 * @since 4.2.1
 */
export const text = () => {
  const annotation: FieldAnnotation = { kind: "text" }
  return <S extends Schema.Top>(self: S): S["Rebuild"] => self.annotate({ [fieldKey]: annotation })
}

/**
 * Renames the child element of a struct field, or puts it in another
 * namespace.
 *
 * **Details**
 *
 * Without `name`, the element is named after the field's key, and without
 * `namespace` it is in the namespace of the struct's other children. Use
 * `namespace: ""` for an element in no namespace. On a member of a union of
 * structs, `name` names the element of that member.
 *
 * On a field whose schema is `Xsd.Any`, `name` reads and writes the element of
 * that name as a raw element instead of collecting unknown elements.
 *
 * **Example** (Mapping a field to an element whose name is not a valid key)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Soap } from "effect/soap"
 *
 * const Order = Schema.Struct({
 *   giftNote: Schema.optional(Schema.String.pipe(Soap.child({ name: "Gift-Note" })))
 * })
 * ```
 *
 * @stability experimental
 * @category annotations
 * @since 4.2.1
 */
export const child = (options: {
  readonly name?: string | undefined
  readonly namespace?: string | undefined
}) => {
  if (options.name !== undefined) checkName(options.name, "Soap.child")
  const annotation: FieldAnnotation = { kind: "child", name: options.name, namespace: options.namespace }
  return <S extends Schema.Top>(self: S): S["Rebuild"] => self.annotate({ [fieldKey]: annotation })
}

/**
 * Sets whether the child elements and attributes of a struct are qualified,
 * like `elementFormDefault` and `attributeFormDefault` in XSD.
 *
 * **Details**
 *
 * - `elements`: `"qualified"` (the default) puts child elements in the
 *   namespace of the struct's element, and `"unqualified"` puts them in no
 *   namespace.
 * - `attributes`: `"unqualified"` (the default) puts attributes in no
 *   namespace, and `"qualified"` puts them in the namespace of the struct's
 *   element, as in `o:version="2"`.
 *
 * Nested structs inherit the setting unless they set their own, as the form
 * defaults of an XSD apply to the whole schema. A field's own `namespace`
 * takes precedence.
 *
 * **Example** (Qualifying attributes)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Soap } from "effect/soap"
 *
 * const o = "urn:example:orders"
 * const Request = Schema.Struct({
 *   version: Schema.String.pipe(Soap.attribute())
 * }).pipe(Soap.element(o, "GetOrdersRequest"), Soap.form({ attributes: "qualified" }))
 * ```
 *
 * @stability experimental
 * @category annotations
 * @since 4.2.1
 */
export const form = (options: {
  readonly elements?: "qualified" | "unqualified" | undefined
  readonly attributes?: "qualified" | "unqualified" | undefined
}) => {
  const annotation: FormAnnotation = { elements: options.elements, attributes: options.attributes }
  return <S extends Schema.Top>(self: S): S["Rebuild"] => self.annotate({ [formKey]: annotation })
}
