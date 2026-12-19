/**
 * The XML mapping behind the `Soap` annotations and the `Xsd` datatypes:
 * annotation keys and readers, the lexical helpers both share, and the
 * `decode` and `encode` that `SoapClient` uses. `Soap.ts` and `Xsd.ts` build on
 * this module, so it imports neither.
 *
 * @internal
 */
import * as Effect from "../../Effect.ts"
import * as Xml from "../../encoding/Xml.ts"
import { memoize } from "../../Function.ts"
import * as InternalAnnotations from "../../internal/schema/annotations.ts"
import * as Option from "../../Option.ts"
import * as Predicate from "../../Predicate.ts"
import * as Result from "../../Result.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import * as SchemaIssue from "../../SchemaIssue.ts"
import * as SchemaParser from "../../SchemaParser.ts"
import * as SchemaTransformation from "../../SchemaTransformation.ts"

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace"
const XMLNS_NAMESPACE = "http://www.w3.org/2000/xmlns/"
const XSI_NAMESPACE = "http://www.w3.org/2001/XMLSchema-instance"

/** @internal */
export const elementKey = "~effect/soap/Soap/element"
/** @internal */
export const fieldKey = "~effect/soap/Soap/field"
/** @internal */
export const formKey = "~effect/soap/Soap/form"
/** @internal */
export const anyKey = "~effect/soap/Xsd/any"

type Form = "qualified" | "unqualified"

/** @internal */
export interface FieldAnnotation {
  readonly kind: "attribute" | "text" | "child"
  readonly name?: string | undefined
  readonly namespace?: string | undefined
}

/** @internal */
export interface FormAnnotation {
  readonly elements?: Form | undefined
  readonly attributes?: Form | undefined
}

// -----------------------------------------------------------------------------
// Decoding and encoding
// -----------------------------------------------------------------------------

/**
 * Creates a function that decodes an element into a value of the schema.
 *
 * - The element and its descendants must have the `namespace`, `localName`
 *   and `namespaces` that `Xml.elements` gives elements collected from events
 *   decoded with `namespaces: "strict"`. An element without them fails.
 * - When the schema has a `Soap.element` name, the element must have it.
 * - Child elements are matched by namespace and local name, in any order.
 *   Unknown child elements, unknown attributes and text between child
 *   elements are ignored, unless `parseOptions` sets
 *   `onExcessProperty: "error"`.
 * - Failures are `Schema.SchemaError`s whose paths name elements by their
 *   local names, attributes as `@name`, and repeated elements by their index.
 *
 * The schema is compiled when `decode` is called, which throws for schemas
 * that cannot be mapped to XML, such as records, tuples, symbols or unions
 * that mix simple values and structs.
 *
 * @internal
 */
export const decode = <S extends Schema.Constraint>(
  schema: S,
  options?: {
    readonly parseOptions?: SchemaAST.ParseOptions | undefined
  }
): (element: Xml.Element) => Effect.Effect<S["Type"], Schema.SchemaError, S["DecodingServices"]> => {
  const codec = getCodec(schema.ast)
  const parseOptions = options?.parseOptions
  const strict = parseOptions?.onExcessProperty === "error"
  const name = codec.name
  return (input) =>
    Effect.suspend(() => {
      const checked = namespaced(input)
      if (Result.isFailure(checked)) {
        return invalidElement(
          `Expected an element with namespaces, got <${checked.failure.name}> without them: decode with namespaces: "strict"`
        )
      }
      const element = checked.success
      if (name !== undefined && (element.namespace !== name.namespace || element.localName !== name.localName)) {
        return invalidElement(`Expected the element ${clark(name)}, got ${clark(element)}`)
      }
      const shape = codec.shape(name?.namespace ?? element.namespace)
      let tree: unknown
      try {
        tree = readElement(shape, element, [], strict)
      } catch (error) {
        if (error instanceof ReadError) return Effect.fail(new Schema.SchemaError(error.issue))
        throw error
      }
      return Effect.mapError(
        codec.decodeTree(tree, parseOptions),
        (issue) => new Schema.SchemaError(rewriteIssue(issue, shape, tree))
      )
    })
}

/**
 * Creates a function that encodes a value of the schema as an element.
 *
 * The schema must have a `Soap.element` name, unless it is a union of named
 * structs or `Xsd.Any`. Every element of the result has a `namespace`,
 * `localName` and `namespaces`, as if decoded with `namespaces: "strict"`, so
 * it can be decoded again or written with `Xml.toEvents`.
 *
 * - `prefixes` maps prefixes to the namespaces they should be used for, such
 *   as `{ o: "urn:example:orders" }`. The `""` prefix makes a namespace the
 *   default namespace. Other namespaces get the prefixes `ns1`, `ns2`, and so
 *   on, and the XML Schema instance namespace gets `xsi`.
 * - `declared` maps the prefixes already declared by the ancestors the element
 *   will be written in, such as a SOAP Envelope, to their namespaces. They are
 *   used and not declared again.
 * - The root element declares every other namespace that it or its
 *   descendants use, so `Xml.toEvents` writes valid XML.
 * - `Xsd.Any` elements are written as they are, with declarations added for
 *   the prefixes they use that are bound differently where they are written.
 *
 * The schema is compiled when `encode` is called, which throws for schemas
 * that cannot be mapped to XML, for invalid prefixes, and for a schema without
 * an element name.
 *
 * @internal
 */
export const encode = <S extends Schema.Constraint>(
  schema: S,
  options?: {
    readonly prefixes?: Readonly<Record<string, string>> | undefined
    readonly declared?: Readonly<Record<string, string>> | undefined
    readonly parseOptions?: SchemaAST.ParseOptions | undefined
  }
): (value: S["Type"]) => Effect.Effect<Xml.Element, Schema.SchemaError, S["EncodingServices"]> => {
  const codec = getCodec(schema.ast)
  const prefixes = checkPrefixes(options?.prefixes)
  const declared = options?.declared
  const parseOptions = options?.parseOptions
  const name = codec.name
  const shape = codec.shape(name?.namespace ?? "")
  const root = settleShape(shape)
  if (name === undefined && root._tag !== "Choice" && root._tag !== "Any") {
    throw new Error("Soap: the schema needs a Soap.element annotation to name its element")
  }
  const rootName = name ?? unnamed
  return (value) =>
    Effect.flatMap(
      Effect.mapError(codec.encodeTree(value, parseOptions), (issue) => new Schema.SchemaError(issue)),
      (tree) =>
        Effect.suspend(() => {
          const out: Array<OutNode> = []
          try {
            writeElement(shape, rootName, tree, out)
          } catch (error) {
            if (error instanceof ReadError) return Effect.fail(new Schema.SchemaError(error.issue))
            throw error
          }
          return Effect.succeed(serialize(out[0], prefixes, declared))
        })
    )
}

// -----------------------------------------------------------------------------
// Lexical forms
// -----------------------------------------------------------------------------

/** @internal */
export const integerPattern = /^[+-]?\d+$/
const doublePattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

/**
 * XSD collapses whitespace for every simple type except strings.
 *
 * @internal
 */
export function collapse(input: string): string {
  return input.replace(/[\t\n\r ]+/g, " ").replace(/^ | $/g, "")
}

/** @internal */
export function invalid(expected: string, input: unknown, options: SchemaAST.ParseOptions) {
  return Effect.fail(new SchemaIssue.InvalidValue({ expected }, input, options))
}

function parseDouble(input: string): number | undefined {
  switch (input) {
    case "INF":
    case "+INF":
      return Infinity
    case "-INF":
      return -Infinity
    case "NaN":
      return NaN
  }
  return doublePattern.test(input) ? Number(input) : undefined
}

/**
 * Writes the shortest digits that read back as the number, without an
 * exponent, which is a valid xs:double and, for finite numbers, a valid
 * xs:decimal.
 *
 * @internal
 */
export function formatDouble(value: number): string {
  if (Number.isNaN(value)) return "NaN"
  if (value === Infinity) return "INF"
  if (value === -Infinity) return "-INF"
  if (Object.is(value, -0)) return "-0"
  const text = String(value)
  const e = text.indexOf("e")
  if (e === -1) return text
  const negative = text.startsWith("-")
  const mantissa = text.slice(negative ? 1 : 0, e)
  const exponent = Number(text.slice(e + 1))
  const dot = mantissa.indexOf(".")
  const digits = dot === -1 ? mantissa : mantissa.slice(0, dot) + mantissa.slice(dot + 1)
  const point = (dot === -1 ? mantissa.length : dot) + exponent
  const out = point <= 0
    ? `0.${"0".repeat(-point)}${digits}`
    : point >= digits.length
    ? digits + "0".repeat(point - digits.length)
    : `${digits.slice(0, point)}.${digits.slice(point)}`
  return negative ? `-${out}` : out
}

function parseBoolean(input: string): boolean | undefined {
  switch (input) {
    case "true":
    case "1":
      return true
    case "false":
    case "0":
      return false
  }
  return undefined
}

function formatLiteral(literal: SchemaAST.LiteralValue): string {
  switch (typeof literal) {
    case "string":
      return literal
    case "number":
      return formatDouble(literal)
    default:
      return String(literal)
  }
}

// -----------------------------------------------------------------------------
// Names and annotations
// -----------------------------------------------------------------------------

const nameStart = "A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D" +
  "\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}"
const ncNamePattern = new RegExp(`^[${nameStart}][${nameStart}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*$`, "u")

function isNCName(name: string): boolean {
  return ncNamePattern.test(name)
}

/** @internal */
export function checkName(name: string, where: string): void {
  if (!isNCName(name)) throw new Error(`${where}: ${JSON.stringify(name)} is not a valid XML local name`)
}

function clark(name: Xml.QName): string {
  return `{${name.namespace}}${name.localName}`
}

// Annotations can be on the node or on any of its checks, since `annotate` puts
// them on the last check and later checks have their own annotations
function findOwn<A>(ast: SchemaAST.AST, key: string): A | undefined {
  const checks = ast.checks
  if (checks !== undefined) {
    for (let i = checks.length - 1; i >= 0; i--) {
      const value = checks[i].annotations?.[key]
      if (value !== undefined) return value as A
    }
  }
  return ast.annotations?.[key] as A | undefined
}

// Looks through the schemas a schema is encoded through, such as the struct of
// a class, outermost first
function findInChain<A>(ast: SchemaAST.AST, key: string): A | undefined {
  const own = findOwn<A>(ast, key)
  if (own !== undefined || ast.encoding === undefined) return own
  for (const link of ast.encoding) {
    const found = findInChain<A>(link.to, key)
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * The root element name given by `Soap.element`. It is found through the
 * schemas a schema is encoded through, so a `Schema.Class` built from an
 * annotated struct has the name of the struct.
 *
 * @internal
 */
export const elementName = (schema: Schema.Constraint): Xml.QName | undefined =>
  findInChain<Xml.QName>(schema.ast, elementKey)

function isAnyNode(ast: SchemaAST.AST): boolean {
  return findOwn<boolean>(ast, anyKey) === true
}

/** @internal */
export function isNamespacedElement(input: unknown): input is Xml.Element {
  return Predicate.isObject(input) && typeof (input as any).name === "string" &&
    typeof (input as any).namespace === "string" && typeof (input as any).localName === "string" &&
    Predicate.isObject((input as any).attributes) && Array.isArray((input as any).children) &&
    Predicate.isObject((input as any).namespaces)
}

function describeAst(ast: SchemaAST.AST): string {
  return InternalAnnotations.getExpected(ast)
}

function unsupported(ast: SchemaAST.AST, reason: string): Error {
  return new Error(`Soap: ${reason}, got ${describeAst(ast)}`)
}

// -----------------------------------------------------------------------------
// Codec derivation
// -----------------------------------------------------------------------------

// The derived codec decodes an intermediate tree into the schema's type:
// - text is a string, xsi:nil is `null`, and an absent element is a missing key
// - a struct is an object keyed by its field keys
// - a repeated element is an array
// - a raw element is itself
// - a member of a choice is `{ member, value }`, where `member` is the index of
//   the member in its union

interface MemberInfo {
  readonly index: number
  readonly ast: SchemaAST.AST
}

const memberWrappers = new WeakMap<SchemaAST.AST, MemberInfo>()

type Kind = "text" | "nil" | "absent" | "never" | "complex" | "list" | "any" | "choice" | "member" | "unsupported"

function isTrivialKind(kind: Kind): boolean {
  return kind === "absent" || kind === "nil" || kind === "never"
}

const forcing = new Set<SchemaAST.AST>()

function kindOf(ast: SchemaAST.AST): Kind {
  const node = SchemaAST.getLastEncoding(ast)
  switch (node._tag) {
    case "String":
    case "TemplateLiteral":
    case "Literal":
    case "Enum":
      return "text"
    case "Null":
      return "nil"
    case "Undefined":
    case "Void":
      return "absent"
    case "Never":
      return "never"
    case "Objects":
      return memberWrappers.has(node) ? "member" : "complex"
    case "Arrays":
      return "list"
    case "Unknown":
      return isAnyNode(node) ? "any" : "unsupported"
    case "Suspend": {
      if (forcing.has(node)) {
        throw new Error("Soap: a recursive schema needs a struct between a Schema.suspend and itself")
      }
      forcing.add(node)
      try {
        return kindOf(node.thunk())
      } finally {
        forcing.delete(node)
      }
    }
    case "Union": {
      const kinds = node.types.map(kindOf)
      if (kinds.includes("member")) return "choice"
      const significant = kinds.filter((kind) => !isTrivialKind(kind))
      if (significant.length === 0) return kinds.includes("nil") ? "nil" : "absent"
      if (significant.every((kind) => kind === "text")) return "text"
      return significant.length === 1 ? significant[0] : "unsupported"
    }
    default:
      return "unsupported"
  }
}

function makeTransformation<T, E>(
  expected: string,
  parse: (input: string) => T | undefined,
  format: (value: T) => E
) {
  return SchemaTransformation.transformEffect<T, E>({
    decode: (input, options) => {
      const value = parse(collapse(input as string))
      return value === undefined ? invalid(expected, input, options) : Effect.succeed(value)
    },
    encode: (value) => Effect.succeed(format(value))
  })
}

const numberLink = new SchemaAST.Link(
  SchemaAST.string,
  makeTransformation<number, string>("an xs:double", parseDouble, formatDouble)
)

const booleanLink = new SchemaAST.Link(
  SchemaAST.string,
  makeTransformation<boolean, string>("an xs:boolean", parseBoolean, String)
)

const bigIntLink = new SchemaAST.Link(
  SchemaAST.string,
  makeTransformation<bigint, string>(
    "an xs:integer",
    (input) => integerPattern.test(input) ? BigInt(input) : undefined,
    String
  )
)

function literalLink(literal: SchemaAST.LiteralValue): SchemaAST.Link {
  const parse = (input: string): SchemaAST.LiteralValue | undefined => {
    switch (typeof literal) {
      case "number":
        return parseDouble(input) === literal ? literal : undefined
      case "boolean":
        return parseBoolean(input) === literal ? literal : undefined
      default:
        return integerPattern.test(input) && BigInt(input) === literal ? literal : undefined
    }
  }
  return new SchemaAST.Link(
    SchemaAST.string,
    makeTransformation<SchemaAST.LiteralValue, string>(JSON.stringify(formatLiteral(literal)), parse, formatLiteral)
  )
}

function enumLink(ast: SchemaAST.Enum): SchemaAST.Link {
  const parse = (input: string): string | number | undefined => {
    for (const [, value] of ast.enums) {
      if (typeof value === "string" ? value === input : parseDouble(input) === value) return value
    }
    return undefined
  }
  return new SchemaAST.Link(
    SchemaAST.string,
    makeTransformation<string | number, string>(
      describeAst(ast),
      parse,
      (value) => typeof value === "string" ? value : formatDouble(value)
    )
  )
}

const memberTransformation = (index: number) =>
  SchemaTransformation.transform<unknown, { readonly member: number; readonly value: unknown }>({
    decode: (wrapper) => wrapper.value,
    encode: (value) => ({ member: index, value })
  })

function appendEncoding(ast: SchemaAST.AST, link: SchemaAST.Link): SchemaAST.AST {
  return ast.encoding === undefined
    ? SchemaAST.replaceEncoding(ast, [link])
    : SchemaAST.applyToLastLink((to) => appendEncoding(to, link))(ast)
}

function wrapMember(ast: SchemaAST.AST, index: number): SchemaAST.AST {
  const wrapper = new SchemaAST.Objects([
    new SchemaAST.PropertySignature("member", new SchemaAST.Literal(index)),
    new SchemaAST.PropertySignature("value", SchemaAST.unknown)
  ], [])
  memberWrappers.set(wrapper, { index, ast })
  return appendEncoding(ast, new SchemaAST.Link(wrapper, memberTransformation(index)))
}

function withoutConstructorDefault(context: SchemaAST.Context): SchemaAST.Context {
  return context.constructorDefault === undefined ?
    context :
    new SchemaAST.Context(context.isOptional, context.isMutable, undefined, context.annotations)
}

function isList(ast: SchemaAST.Arrays): boolean {
  return ast.rest.length === 1 &&
    ast.elements.every((element) => element === ast.rest[0] && !SchemaAST.isOptional(element))
}

// Derives each body once, as the canonical codecs of Schema do
const deriveBody = memoize((owner: SchemaAST.AST): SchemaAST.AST | null => {
  const body = SchemaAST.replaceContext(owner, undefined)
  const out = deriveStep(body)
  return out === body ? null : out
})

const derive: (ast: SchemaAST.AST) => SchemaAST.AST = SchemaAST.applyToSelfOrLastLinkEncodingIdempotent((ast) => {
  const derived = deriveBody(SchemaAST.getContextOwner(ast))
  if (derived === null) return ast
  const out = SchemaAST.replaceContext(derived, ast.context)
  return ast.context === undefined ?
    out :
    SchemaAST.replaceContextLastLink(out, withoutConstructorDefault(ast.context))
})

function deriveStep(ast: SchemaAST.AST): SchemaAST.AST {
  switch (ast._tag) {
    case "String":
    case "TemplateLiteral":
    case "Null":
    case "Undefined":
    case "Void":
    case "Never":
      return ast
    case "Number":
      return SchemaAST.replaceEncoding(ast, [numberLink])
    case "Boolean":
      return SchemaAST.replaceEncoding(ast, [booleanLink])
    case "BigInt":
      return SchemaAST.replaceEncoding(ast, [bigIntLink])
    case "Literal":
      return typeof ast.literal === "string" ? ast : SchemaAST.replaceEncoding(ast, [literalLink(ast.literal)])
    case "Enum":
      return ast.enums.every(([, value]) => typeof value === "string")
        ? ast
        : SchemaAST.replaceEncoding(ast, [enumLink(ast)])
    case "Unknown":
      if (isAnyNode(ast)) return ast
      throw unsupported(ast, "unknown values have no XML form, use Xsd.Any for raw elements")
    case "Declaration": {
      const typeParameters = ast.typeParameters.map((parameter) => Schema.make(SchemaAST.toEncoded(parameter)))
      const getJsonLink = ast.annotations?.toCodecJson
      const getLink = ast.annotations?.toCodec
      const link = Predicate.isFunction(getJsonLink)
        ? getJsonLink(typeParameters)
        : Predicate.isFunction(getLink)
        ? getLink(typeParameters)
        : undefined
      if (link === undefined) throw unsupported(ast, "this declaration has no codec to derive an XML form from")
      return SchemaAST.replaceEncoding(ast, [SchemaAST.mapLink(link, derive)])
    }
    case "Objects": {
      if (ast.indexSignatures.length > 0) throw unsupported(ast, "records and index signatures are not supported")
      for (const property of ast.propertySignatures) {
        if (typeof property.name !== "string") throw unsupported(ast, "struct keys must be strings")
      }
      return ast.recur(derive)
    }
    case "Arrays":
      if (!isList(ast)) {
        throw unsupported(ast, "tuples are not supported, use Schema.Array or Schema.NonEmptyArray")
      }
      return ast.recur(derive)
    case "Union":
      return deriveUnion(ast)
    case "Suspend":
      return ast.recur(derive)
    default:
      throw unsupported(ast, `${ast._tag} values have no XML form`)
  }
}

function deriveUnion(ast: SchemaAST.Union): SchemaAST.AST {
  const types = ast.types.map(derive)
  const kinds = types.map(kindOf)
  const significant = kinds.filter((kind) => !isTrivialKind(kind))
  if (significant.length <= 1 || significant.every((kind) => kind === "text")) return ast.recur(derive)
  if (!significant.every((kind) => kind === "complex" || kind === "choice")) {
    throw unsupported(ast, "a union must be of simple values, or of structs that name their elements")
  }
  if (kinds.includes("nil")) throw unsupported(ast, "a union of structs cannot be nullable")
  return new SchemaAST.Union(
    types.map((type, i) => isTrivialKind(kinds[i]) ? type : wrapMember(type, i)),
    ast.options,
    ast.annotations,
    ast.checks,
    undefined,
    undefined,
    ast.encodingChecks
  )
}

// -----------------------------------------------------------------------------
// Shapes
// -----------------------------------------------------------------------------

interface Context {
  readonly namespace: string
  readonly elements: Form
  readonly attributes: Form
}

type Shape =
  | { readonly _tag: "Text" }
  | { readonly _tag: "Nil" }
  | { readonly _tag: "Any" }
  | { readonly _tag: "Nullable"; readonly shape: Shape }
  | { readonly _tag: "Lazy"; readonly force: () => Shape }
  | ChoiceShape
  | ComplexShape

interface ChoiceShape {
  readonly _tag: "Choice"
  readonly members: ReadonlyArray<Member>
  readonly byName: ReadonlyMap<string, Member>
}

interface Member {
  readonly index: number
  // `undefined` for a member that is itself a choice
  readonly name: Xml.QName | undefined
  readonly shape: Shape
}

interface ComplexShape {
  readonly _tag: "Complex"
  readonly fields: ReadonlyArray<Field>
  readonly byKey: ReadonlyMap<string, Field>
  readonly elements: ReadonlyMap<string, ElementField>
  readonly attributes: ReadonlyArray<AttributeField>
  readonly text: TextField | undefined
  readonly wildcard: WildcardField | undefined
  // Keys of fields that are `undefined` rather than missing when absent
  readonly undefinedWhenAbsent: ReadonlyArray<string>
}

type Field = ElementField | AttributeField | TextField | WildcardField | ImpliedField

interface ElementField {
  readonly _tag: "Element"
  readonly key: string
  // `undefined` for a choice, whose members name the elements
  readonly name: Xml.QName | undefined
  readonly shape: Shape
  readonly repeated: boolean
  readonly optional: boolean
}

interface AttributeField {
  readonly _tag: "Attribute"
  readonly key: string
  readonly name: Xml.QName
}

interface TextField {
  readonly _tag: "Text"
  readonly key: string
  readonly optional: boolean
}

interface WildcardField {
  readonly _tag: "Wildcard"
  readonly key: string
  readonly repeated: boolean
  readonly optional: boolean
}

// A literal with a constructor default, such as the `_tag` of a tagged class,
// is not written and is supplied when decoding
interface ImpliedField {
  readonly _tag: "Implied"
  readonly key: string
  readonly value: string
}

const textShape: Shape = { _tag: "Text" }
const nilShape: Shape = { _tag: "Nil" }
const anyShape: Shape = { _tag: "Any" }

const shapes = new WeakMap<SchemaAST.AST, Map<string, Shape>>()

function shapeOf(ast: SchemaAST.AST, context: Context, trail: string): Shape {
  const key = `${context.elements}|${context.attributes}|${context.namespace}`
  let cache = shapes.get(ast)
  if (cache === undefined) shapes.set(ast, cache = new Map())
  let shape = cache.get(key)
  if (shape === undefined) {
    shape = compileShape(ast, context, trail)
    cache.set(key, shape)
  }
  return shape
}

function compileShape(ast: SchemaAST.AST, context: Context, trail: string): Shape {
  const node = SchemaAST.getLastEncoding(ast)
  switch (node._tag) {
    case "Suspend": {
      let shape: Shape | undefined
      return { _tag: "Lazy", force: () => shape ??= shapeOf(node.thunk(), context, trail) }
    }
    case "Objects":
      return compileComplex(ast, node, context, trail)
    case "Unknown":
      return anyShape
    case "Arrays":
      throw new Error(`Soap: an array is a repeated element and must be a struct field, at ${trail}`)
    case "Null":
      return nilShape
    case "Union": {
      if (isChoiceUnion(node)) return compileChoice(node, context, trail)
      const kind = kindOf(node)
      const nullable = containsNil(node)
      const member = kind === "text" ? undefined : node.types.find((type) => !isTrivialKind(kindOf(type)))
      const shape = member === undefined ? textShape : shapeOf(member, context, trail)
      return nullable ? { _tag: "Nullable", shape } : shape
    }
    default:
      return textShape
  }
}

// Whether a union has the wrapped members of a choice, rather than wrapping a
// choice in an optional or nullable union
function isChoiceUnion(node: SchemaAST.AST): boolean {
  return SchemaAST.isUnion(node) && node.types.some((type) => memberWrappers.has(SchemaAST.getLastEncoding(type)))
}

// Whether a union that is not a choice has a member of the kind, as `null` is
// nested in `Schema.optional(Schema.NullOr(...))`
function containsKind(union: SchemaAST.Union, kind: Kind): boolean {
  return union.types.some((type) => {
    if (kindOf(type) === kind) return true
    const node = SchemaAST.getLastEncoding(type)
    return SchemaAST.isUnion(node) && !isChoiceUnion(node) && containsKind(node, kind)
  })
}

function containsNil(union: SchemaAST.Union): boolean {
  return containsKind(union, "nil")
}

// Whether a field accepts `undefined` for an absent element, as
// `Schema.UndefinedOr` and `Schema.NullishOr` do without being optional
function acceptsUndefined(ast: SchemaAST.AST): boolean {
  const node = SchemaAST.getLastEncoding(ast)
  return SchemaAST.isUnion(node) && !isChoiceUnion(node) && containsKind(node, "absent")
}

// Unwraps the optional and nullable unions around a node
function significantNode(ast: SchemaAST.AST): { readonly node: SchemaAST.AST; readonly nullable: boolean } {
  let node = SchemaAST.getLastEncoding(ast)
  let nullable = false
  for (let depth = 0; depth < 100; depth++) {
    if (SchemaAST.isSuspend(node)) {
      node = SchemaAST.getLastEncoding(node.thunk())
    } else if (SchemaAST.isUnion(node) && !isChoiceUnion(node)) {
      const members = node.types.filter((type) => !isTrivialKind(kindOf(type)))
      if (members.length !== 1) break
      nullable ||= containsNil(node)
      node = SchemaAST.getLastEncoding(members[0])
    } else {
      break
    }
  }
  return { node, nullable }
}

function fieldAnnotation(ast: SchemaAST.AST): FieldAnnotation | undefined {
  const own = findInChain<FieldAnnotation>(ast, fieldKey)
  if (own !== undefined) return own
  const node = SchemaAST.getLastEncoding(ast)
  if (SchemaAST.isUnion(node) && !isChoiceUnion(node)) {
    const members = node.types.filter((type) => !isTrivialKind(kindOf(type)))
    return members.length === 1 ? fieldAnnotation(members[0]) : undefined
  }
  if (SchemaAST.isArrays(node)) return fieldAnnotation(node.rest[0])
  return undefined
}

function impliedValue(ast: SchemaAST.AST): string | undefined {
  return SchemaAST.isLiteral(ast) && ast.context?.constructorDefault !== undefined && !SchemaAST.isOptional(ast)
    ? formatLiteral(ast.literal)
    : undefined
}

function compileComplex(ast: SchemaAST.AST, objects: SchemaAST.Objects, context: Context, trail: string): Shape {
  const form = findInChain<FormAnnotation>(ast, formKey)
  const elementsForm = form?.elements ?? context.elements
  const attributesForm = form?.attributes ?? context.attributes
  const childNamespace = elementsForm === "qualified" ? context.namespace : ""
  const attributeNamespace = attributesForm === "qualified" ? context.namespace : ""
  const fields: Array<Field> = []
  const elements = new Map<string, ElementField>()
  const attributes: Array<AttributeField> = []
  const attributeNames = new Set<string>()
  let text: TextField | undefined
  let wildcard: WildcardField | undefined
  const undefinedWhenAbsent: Array<string> = []

  const register = (name: Xml.QName, field: ElementField, at: string) => {
    if (elements.has(clark(name))) {
      throw new Error(`Soap: two fields of ${trail} map to the element ${clark(name)}, at ${at}`)
    }
    elements.set(clark(name), field)
  }

  for (const property of objects.propertySignatures) {
    const key = property.name as string
    const type = property.type
    const at = `${trail}.${key}`
    const annotation = fieldAnnotation(type)
    if (annotation === undefined) {
      const value = impliedValue(type)
      if (value !== undefined) {
        fields.push({ _tag: "Implied", key, value })
        continue
      }
    }
    const optionalKey = SchemaAST.isOptional(type) || SchemaAST.isOptional(SchemaAST.getLastEncoding(type))
    const optional = optionalKey || acceptsUndefined(type)
    const { node, nullable } = significantNode(type)
    const repeated = SchemaAST.isArrays(node)
    if (!optionalKey && optional && annotation?.kind !== "text") undefinedWhenAbsent.push(key)
    if (repeated && nullable) throw new Error(`Soap: a repeated element cannot be nullable, at ${at}`)
    const item = repeated ? node.rest[0] : type
    const kind = kindOf(item)
    if (kind === "list") throw new Error(`Soap: arrays of arrays are not supported, at ${at}`)
    if (kind === "unsupported") throw new Error(`Soap: ${describeAst(item)} has no XML form, at ${at}`)
    switch (annotation?.kind) {
      case "attribute":
      case "text": {
        if (repeated || (kind !== "text" && kind !== "absent")) {
          throw new Error(`Soap: an ${annotation.kind} must be a single simple value, at ${at}`)
        }
        // xsi:nil marks elements, so an attribute or text has no way to write null
        const encoded = SchemaAST.getLastEncoding(type)
        if (nullable || (SchemaAST.isUnion(encoded) && containsNil(encoded))) {
          const label = annotation.kind === "text" ? "a text field" : "an attribute"
          throw new Error(`Soap: ${label} cannot be nullable, make it optional instead, at ${at}`)
        }
        if (annotation.kind === "text") {
          if (text !== undefined) throw new Error(`Soap: ${trail} has more than one text field`)
          fields.push(text = { _tag: "Text", key, optional })
        } else {
          const name = { namespace: annotation.namespace ?? attributeNamespace, localName: annotation.name ?? key }
          checkName(name.localName, `Soap: the attribute at ${at}`)
          if (
            (name.namespace === "" && name.localName === "xmlns") || name.namespace === XMLNS_NAMESPACE ||
            attributeNames.has(clark(name))
          ) {
            throw new Error(`Soap: the attribute ${clark(name)} at ${at} is reserved or used twice`)
          }
          attributeNames.add(clark(name))
          const field: AttributeField = { _tag: "Attribute", key, name }
          attributes.push(field)
          fields.push(field)
        }
        break
      }
      default: {
        if (kind === "any" && annotation?.name === undefined) {
          if (wildcard !== undefined) throw new Error(`Soap: ${trail} has more than one Xsd.Any field`)
          fields.push(wildcard = { _tag: "Wildcard", key, repeated, optional })
          break
        }
        if (kind === "choice") {
          if (annotation?.name !== undefined) {
            throw new Error(`Soap: name the members of the union at ${at}, not the field`)
          }
          const choice = compileChoice(
            significantNode(item).node,
            {
              ...context,
              namespace: annotation?.namespace ?? childNamespace,
              elements: elementsForm,
              attributes: attributesForm
            },
            at
          )
          const field: ElementField = { _tag: "Element", key, name: undefined, shape: choice, repeated, optional }
          for (const member of choiceNames(choice)) register(member, field, at)
          fields.push(field)
          break
        }
        const name = { namespace: annotation?.namespace ?? childNamespace, localName: annotation?.name ?? key }
        checkName(name.localName, `Soap: the element at ${at}, rename it with Soap.child({ name })`)
        const shape = shapeOf(
          item,
          { namespace: name.namespace, elements: elementsForm, attributes: attributesForm },
          at
        )
        const field: ElementField = { _tag: "Element", key, name, shape, repeated, optional }
        register(name, field, at)
        fields.push(field)
      }
    }
  }
  if (text !== undefined && (elements.size > 0 || wildcard !== undefined)) {
    throw new Error(`Soap: ${trail} mixes a text field with child elements, which is not supported`)
  }
  return {
    _tag: "Complex",
    fields,
    byKey: new Map(fields.map((field) => [field.key, field])),
    elements,
    attributes,
    text,
    wildcard,
    undefinedWhenAbsent
  }
}

function memberName(ast: SchemaAST.AST, namespace: string, trail: string): Xml.QName {
  const field = findInChain<FieldAnnotation>(ast, fieldKey)
  if (field !== undefined) {
    if (field.kind !== "child" || field.name === undefined) {
      throw new Error(`Soap: a member of the union at ${trail} must be named with Soap.child({ name })`)
    }
    return { namespace: field.namespace ?? namespace, localName: field.name }
  }
  const element = findInChain<Xml.QName>(ast, elementKey)
  if (element !== undefined) return element
  throw new Error(
    `Soap: each member of the union at ${trail} needs Soap.child({ name }) or Soap.element to name its element`
  )
}

function compileChoice(union: SchemaAST.AST, context: Context, trail: string): ChoiceShape {
  if (!SchemaAST.isUnion(union)) throw new Error(`Soap: expected a union at ${trail}`)
  const members: Array<Member> = []
  const byName = new Map<string, Member>()
  for (const type of union.types) {
    const info = memberWrappers.get(SchemaAST.getLastEncoding(type))
    if (info === undefined) continue
    let member: Member
    if (kindOf(info.ast) === "choice") {
      member = {
        index: info.index,
        name: undefined,
        shape: compileChoice(significantNode(info.ast).node, context, trail)
      }
    } else {
      const name = memberName(info.ast, context.namespace, trail)
      member = {
        index: info.index,
        name,
        shape: shapeOf(info.ast, { ...context, namespace: name.namespace }, `${trail}<${name.localName}>`)
      }
    }
    for (const name of memberNames(member)) {
      if (byName.has(clark(name))) throw new Error(`Soap: two members of the union at ${trail} are ${clark(name)}`)
      byName.set(clark(name), member)
    }
    members.push(member)
  }
  return { _tag: "Choice", members, byName }
}

function memberNames(member: Member): ReadonlyArray<Xml.QName> {
  return member.name !== undefined ? [member.name] : choiceNames(member.shape as ChoiceShape)
}

function choiceNames(choice: ChoiceShape): ReadonlyArray<Xml.QName> {
  return choice.members.flatMap(memberNames)
}

// Compiles the shapes behind `Schema.suspend` too, so that errors are thrown
// when the codec is made
function forceShapes(shape: Shape, seen: Set<Shape> = new Set()): void {
  if (seen.has(shape)) return
  seen.add(shape)
  switch (shape._tag) {
    case "Lazy":
      return forceShapes(shape.force(), seen)
    case "Nullable":
      return forceShapes(shape.shape, seen)
    case "Choice":
      for (const member of shape.members) forceShapes(member.shape, seen)
      return
    case "Complex":
      for (const field of shape.fields) if (field._tag === "Element") forceShapes(field.shape, seen)
  }
}

function settleShape(shape: Shape): Shape {
  while (shape._tag === "Lazy" || shape._tag === "Nullable") {
    shape = shape._tag === "Lazy" ? shape.force() : shape.shape
  }
  return shape
}

function isNillable(shape: Shape): boolean {
  while (shape._tag === "Lazy") shape = shape.force()
  return shape._tag === "Nullable" || shape._tag === "Nil"
}

interface Codec {
  readonly name: Xml.QName | undefined
  readonly shape: (namespace: string) => Shape
  readonly decodeTree: (input: unknown, options?: SchemaAST.ParseOptions) => Effect.Effect<any, SchemaIssue.Issue, any>
  readonly encodeTree: (input: unknown, options?: SchemaAST.ParseOptions) => Effect.Effect<any, SchemaIssue.Issue, any>
}

const codecs = new WeakMap<SchemaAST.AST, Codec>()

function getCodec(ast: SchemaAST.AST): Codec {
  const cached = codecs.get(ast)
  if (cached !== undefined) return cached
  const derived = derive(ast)
  const name = findInChain<Xml.QName>(ast, elementKey)
  const kind = kindOf(derived)
  if (kind === "list") throw new Error("Soap: a root schema cannot be an array, make it a field of a struct")
  if (kind === "choice" && name !== undefined) {
    throw new Error("Soap: a union is written as the element of one of its members, name the members instead")
  }
  if (kind === "unsupported") throw unsupported(derived, "this schema has no XML form")
  const shapesByNamespace = new Map<string, Shape>()
  const trail = name?.localName ?? "root"
  const shape = (namespace: string): Shape => {
    let shape = shapesByNamespace.get(namespace)
    if (shape === undefined) {
      shape = shapeOf(derived, { namespace, elements: "qualified", attributes: "unqualified" }, trail)
      forceShapes(shape)
      shapesByNamespace.set(namespace, shape)
    }
    return shape
  }
  shape(name?.namespace ?? "")
  const schema = Schema.make(derived)
  const codec: Codec = {
    name,
    shape,
    decodeTree: SchemaParser.decodeUnknownEffect(schema),
    encodeTree: SchemaParser.encodeUnknownEffect(schema)
  }
  codecs.set(ast, codec)
  return codec
}

// -----------------------------------------------------------------------------
// Reading elements
// -----------------------------------------------------------------------------

// An element collected from events decoded with `namespaces: "strict"`
interface NamespacedElement extends Xml.Element {
  readonly namespace: string
  readonly localName: string
  readonly namespaces: Xml.Namespaces
  readonly children: ReadonlyArray<NamespacedElement | string>
}

// Narrows an element when it and its descendants all have resolved names, or
// returns the first element without them
function namespaced(element: Xml.Element): Result.Result<NamespacedElement, Xml.Element> {
  const pending = [element]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.namespace === undefined || next.localName === undefined || next.namespaces === undefined) {
      return Result.fail(next)
    }
    for (const child of next.children) {
      if (typeof child !== "string") pending.push(child)
    }
  }
  return Result.succeed(element as NamespacedElement)
}

function invalidElement(message: string): Effect.Effect<never, Schema.SchemaError> {
  return Effect.fail(new Schema.SchemaError(new SchemaIssue.InvalidValue({ message })))
}

class ReadError {
  readonly issue: SchemaIssue.Issue
  constructor(issue: SchemaIssue.Issue) {
    this.issue = issue
  }
}

function fail(path: ReadonlyArray<PropertyKey>, message: string): never {
  const issue = new SchemaIssue.InvalidValue({ message })
  throw new ReadError(path.length === 0 ? issue : new SchemaIssue.Pointer(path, issue))
}

// A nilled element must have no content (XSD Part 1, Validation Rule cvc-elt 3.3.4)
function isNil(element: NamespacedElement, path: ReadonlyArray<PropertyKey>): boolean {
  const value = Option.getOrUndefined(Xml.attribute(element, XSI_NAMESPACE, "nil"))
  if (value === undefined) return false
  const nil = parseBoolean(collapse(value))
  if (nil === undefined) fail(path, `Expected xsi:nil to be a boolean, got ${JSON.stringify(value)}`)
  if (nil && element.children.some((child) => typeof child !== "string" || child.length > 0)) {
    fail(path, `Expected no content in an element with xsi:nil="true"`)
  }
  return nil
}

function textContent(element: NamespacedElement): string {
  let out = ""
  for (const child of element.children) if (typeof child === "string") out += child
  return out
}

function readText(element: NamespacedElement, path: ReadonlyArray<PropertyKey>): string {
  let out = ""
  for (const child of element.children) {
    if (typeof child !== "string") fail(path, `Expected text, got the element ${clark(child)}`)
    out += child
  }
  return out
}

function readElement(
  shape: Shape,
  element: NamespacedElement,
  path: ReadonlyArray<PropertyKey>,
  strict: boolean
): unknown {
  switch (shape._tag) {
    case "Lazy":
      return readElement(shape.force(), element, path, strict)
    case "Nullable":
      return isNil(element, path) ? null : readElement(shape.shape, element, path, strict)
    case "Nil":
      return isNil(element, path) ? null : readText(element, path)
    case "Any":
      return element
    case "Text":
      if (isNil(element, path)) fail(path, `Expected a value, got xsi:nil="true"`)
      return readText(element, path)
    case "Choice": {
      const member = shape.byName.get(clark(element))
      if (member === undefined) {
        const names = choiceNames(shape).map(clark).join(", ")
        return fail(path, `Expected one of the elements ${names}, got ${clark(element)}`)
      }
      return { member: member.index, value: readElement(member.shape, element, path, strict) }
    }
    case "Complex":
      if (isNil(element, path)) fail(path, `Expected a value, got xsi:nil="true"`)
      return readComplex(shape, element, path, strict)
  }
}

function readComplex(
  shape: ComplexShape,
  element: NamespacedElement,
  path: ReadonlyArray<PropertyKey>,
  strict: boolean
): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null)
  for (const field of shape.fields) {
    switch (field._tag) {
      case "Attribute": {
        const value = Option.getOrUndefined(Xml.attribute(element, field.name.namespace, field.name.localName))
        if (value !== undefined) out[field.key] = value
        break
      }
      case "Implied":
        out[field.key] = field.value
        break
      case "Text": {
        const value = textContent(element)
        if (value !== "" || !field.optional) out[field.key] = value
        break
      }
    }
  }
  let wildcard: Array<NamespacedElement> | undefined
  for (const child of element.children) {
    if (typeof child === "string") {
      if (strict && shape.text === undefined && collapse(child) !== "") fail(path, "Unexpected text")
      continue
    }
    const field = shape.elements.get(clark(child))
    if (field === undefined) {
      if (shape.wildcard !== undefined) (wildcard ??= []).push(child)
      else if (strict) fail([...path, child.localName], "Unexpected element")
      continue
    }
    const items = field.repeated ? (out[field.key] ??= []) as Array<unknown> : undefined
    const childPath = items === undefined ? [...path, child.localName] : [...path, child.localName, items.length]
    if (items === undefined && Object.hasOwn(out, field.key)) fail(childPath, "Expected the element at most once")
    if (isNil(child, childPath) && !isNillable(field.shape)) {
      if (field.optional && items === undefined) continue
      fail(childPath, `Expected a value, got xsi:nil="true"`)
    }
    const value = readElement(field.shape, child, childPath, strict)
    if (items === undefined) out[field.key] = value
    else items.push(value)
  }
  for (const field of shape.fields) {
    if (field._tag === "Element" && field.repeated && !Object.hasOwn(out, field.key) && !field.optional) {
      out[field.key] = []
    }
  }
  if (shape.wildcard !== undefined) {
    const field = shape.wildcard
    if (field.repeated) {
      if (wildcard !== undefined || !field.optional) out[field.key] = wildcard ?? []
    } else if (wildcard !== undefined) {
      if (wildcard.length > 1) fail([...path, wildcard[1].localName], "Expected at most one other element")
      out[field.key] = wildcard[0]
    }
  }
  for (const key of shape.undefinedWhenAbsent) {
    if (!Object.hasOwn(out, key)) out[key] = undefined
  }
  if (strict) checkAttributes(shape, element, path)
  return out
}

function checkAttributes(shape: ComplexShape, element: NamespacedElement, path: ReadonlyArray<PropertyKey>) {
  for (const name of Object.keys(element.attributes)) {
    if (name === "xmlns" || name.startsWith("xmlns:")) continue
    const colon = name.indexOf(":")
    // A prefixed name resolves as a QName value does; only unprefixed names
    // differ, as attributes do not take the default namespace
    const namespace = colon === -1 ? "" : Option.getOrUndefined(Xml.resolveQName(element, name))?.namespace ?? ""
    if (namespace === XSI_NAMESPACE) continue
    const localName = colon === -1 ? name : name.slice(colon + 1)
    if (!shape.attributes.some((field) => field.name.namespace === namespace && field.name.localName === localName)) {
      fail([...path, `@${localName}`], "Unexpected attribute")
    }
  }
}

// Gives the paths of issues from the derived codec the names of the elements
// and attributes they point to
function rewriteIssue(issue: SchemaIssue.Issue, shape: PathShape | undefined, tree: unknown): SchemaIssue.Issue {
  switch (issue._tag) {
    case "Pointer": {
      const path: Array<PropertyKey> = []
      let current: PathShape | undefined = shape
      let value = tree
      for (const segment of issue.path) {
        ;[current, value] = settle(current, value)
        const step = stepPath(current, value, segment)
        if (step.display !== undefined) path.push(step.display)
        current = step.shape
        value = step.tree
      }
      const inner = rewriteIssue(issue.issue, current, value)
      return path.length === 0 ? inner : new SchemaIssue.Pointer(path, inner)
    }
    case "Composite":
      return new SchemaIssue.Composite(
        issue.ast,
        issue.issues.map((inner) => rewriteIssue(inner, shape, tree)) as [
          SchemaIssue.Issue,
          ...Array<SchemaIssue.Issue>
        ],
        ...keepInput(issue)
      )
    case "AnyOf":
      return new SchemaIssue.AnyOf(
        issue.ast,
        issue.issues.map((inner) => rewriteIssue(inner, shape, tree)),
        ...keepInput(issue)
      )
    case "Encoding":
      return new SchemaIssue.Encoding(issue.ast, rewriteIssue(issue.issue, shape, tree), ...keepInput(issue))
    case "Filter":
      return new SchemaIssue.Filter(issue.filter, rewriteIssue(issue.issue, shape, tree), ...keepInput(issue))
    default:
      return issue
  }
}

function keepInput(issue: SchemaIssue.Issue): [unknown, SchemaAST.ParseOptions] | [] {
  return SchemaIssue.hasInput(issue) ? [issue.input, { reportInput: true }] : []
}

type PathShape = Shape | { readonly _tag: "List"; readonly item: Shape }

function isMemberValue(value: unknown): value is { readonly member: number; readonly value: unknown } {
  return Predicate.isObject(value) && typeof (value as any).member === "number" && "value" in value
}

function settle(shape: PathShape | undefined, tree: unknown): [PathShape | undefined, unknown] {
  while (shape !== undefined) {
    if (shape._tag === "Lazy") {
      shape = shape.force()
    } else if (shape._tag === "Nullable") {
      shape = shape.shape
    } else if (shape._tag === "Choice" && isMemberValue(tree)) {
      const index = tree.member
      shape = shape.members.find((member) => member.index === index)?.shape
      tree = tree.value
    } else {
      break
    }
  }
  return [shape, tree]
}

function stepPath(
  shape: PathShape | undefined,
  tree: unknown,
  segment: PropertyKey
): { readonly display: PropertyKey | undefined; readonly shape: PathShape | undefined; readonly tree: unknown } {
  const value = Predicate.isObject(tree) ? (tree as any)[segment] : undefined
  if (shape?._tag === "List") return { display: segment, shape: shape.item, tree: value }
  if (shape?._tag !== "Complex" || typeof segment !== "string") {
    return { display: segment, shape: undefined, tree: value }
  }
  const field = shape.byKey.get(segment)
  switch (field?._tag) {
    case undefined:
    case "Wildcard":
      return { display: segment, shape: undefined, tree: value }
    case "Attribute":
      return { display: `@${field.name.localName}`, shape: undefined, tree: value }
    case "Text":
    case "Implied":
      return { display: undefined, shape: undefined, tree: value }
    case "Element": {
      if (field.repeated) {
        return { display: field.name?.localName ?? segment, shape: { _tag: "List", item: field.shape }, tree: value }
      }
      if (field.name !== undefined) return { display: field.name.localName, shape: field.shape, tree: value }
      return { display: memberLocalName(field.shape, value) ?? segment, shape: field.shape, tree: value }
    }
  }
}

// The local name of the element a choice value was read from
function memberLocalName(shape: Shape, value: unknown): string | undefined {
  while (isMemberValue(value)) {
    const choice = settleShape(shape)
    if (choice._tag !== "Choice") return undefined
    const index = value.member
    const member = choice.members.find((member) => member.index === index)
    if (member === undefined) return undefined
    if (member.name !== undefined) return member.name.localName
    shape = member.shape
    value = value.value
  }
  return undefined
}

// -----------------------------------------------------------------------------
// Writing elements
// -----------------------------------------------------------------------------

interface OutElement {
  readonly _tag: "Element"
  readonly namespace: string
  readonly localName: string
  readonly attributes: ReadonlyArray<{ readonly namespace: string; readonly localName: string; readonly value: string }>
  readonly children: ReadonlyArray<OutNode | string>
}

interface OutRaw {
  readonly _tag: "Raw"
  readonly element: NamespacedElement
}

type OutNode = OutElement | OutRaw

// The name of a root schema without `Soap.element`, whose element is not checked
const unnamed: Xml.QName = { namespace: "", localName: "root" }

function writeElement(shape: Shape, name: Xml.QName, value: unknown, out: Array<OutNode | string>): void {
  switch (shape._tag) {
    case "Lazy":
      return writeElement(shape.force(), name, value, out)
    case "Nullable":
      if (value === null) out.push(nilElement(name))
      else writeElement(shape.shape, name, value, out)
      return
    case "Nil":
      out.push(nilElement(name))
      return
    case "Any": {
      const element = value as NamespacedElement
      // An element named by the schema must have that name, or it would not decode
      if (name !== unnamed && (element.namespace !== name.namespace || element.localName !== name.localName)) {
        fail([], `Expected the element ${clark(name)}, got ${clark(element)}`)
      }
      out.push({ _tag: "Raw", element })
      return
    }
    case "Text":
      out.push({ _tag: "Element", ...name, attributes: [], children: value === "" ? [] : [value as string] })
      return
    case "Choice": {
      const { member: index, value: inner } = value as { readonly member: number; readonly value: unknown }
      const member = shape.members.find((member) => member.index === index)!
      writeElement(member.shape, member.name ?? name, inner, out)
      return
    }
    case "Complex":
      out.push(writeComplex(shape, name, value as Record<string, unknown>))
  }
}

function nilElement(name: Xml.QName): OutElement {
  return {
    _tag: "Element",
    ...name,
    attributes: [{ namespace: XSI_NAMESPACE, localName: "nil", value: "true" }],
    children: []
  }
}

function writeComplex(shape: ComplexShape, name: Xml.QName, value: Record<string, unknown>): OutElement {
  const attributes: Array<{ readonly namespace: string; readonly localName: string; readonly value: string }> = []
  const children: Array<OutNode | string> = []
  for (const field of shape.fields) {
    const item = value[field.key]
    if (item === undefined) continue
    switch (field._tag) {
      case "Attribute":
        attributes.push({ ...field.name, value: item as string })
        break
      case "Text":
        if (item !== "") children.push(item as string)
        break
      case "Wildcard":
        for (const element of field.repeated ? item as ReadonlyArray<NamespacedElement> : [item]) {
          children.push({ _tag: "Raw", element: element as NamespacedElement })
        }
        break
      case "Element": {
        const elementName = field.name ?? name
        if (field.repeated) {
          for (const element of item as ReadonlyArray<unknown>) {
            writeElement(field.shape, elementName, element, children)
          }
        } else {
          writeElement(field.shape, elementName, item, children)
        }
      }
    }
  }
  return { _tag: "Element", ...name, attributes, children }
}

function checkPrefixes(prefixes: Readonly<Record<string, string>> | undefined) {
  if (prefixes === undefined) return undefined
  for (const prefix of Object.keys(prefixes)) {
    const namespace = prefixes[prefix]
    const valid = prefix === ""
      ? namespace !== XML_NAMESPACE && namespace !== XMLNS_NAMESPACE
      : prefix === "xml"
      ? namespace === XML_NAMESPACE
      : isNCName(prefix) && prefix !== "xmlns" && namespace !== "" && namespace !== XML_NAMESPACE &&
        namespace !== XMLNS_NAMESPACE
    if (!valid) {
      throw new Error(
        `Soap: the prefix ${JSON.stringify(prefix)} cannot be bound to ${JSON.stringify(namespace)}`
      )
    }
  }
  return prefixes
}

function serialize(
  root: OutNode | string,
  prefixes: Readonly<Record<string, string>> | undefined,
  declared: Readonly<Record<string, string>> | undefined
): Xml.Element {
  // The bindings in scope at the root. As in `Xml.Namespaces`, the always bound
  // `xml` prefix is not listed.
  const scope: Record<string, string> = Object.create(null)
  if (declared !== undefined) { for (const prefix of Object.keys(declared)) scope[prefix] = declared[prefix] }
  if (typeof root === "string") throw new Error("Soap: expected an element")
  if (root._tag === "Raw") return placeRaw(root.element, scope)

  // Namespaces in the order they are first used
  const elementNamespaces = new Set<string>()
  const attributeNamespaces = new Set<string>()
  const order = new Set<string>()
  const visit = (node: OutNode | string) => {
    if (typeof node === "string" || node._tag === "Raw") return
    elementNamespaces.add(node.namespace)
    order.add(node.namespace)
    for (const attribute of node.attributes) {
      if (attribute.namespace !== "") {
        attributeNamespaces.add(attribute.namespace)
        order.add(attribute.namespace)
      }
    }
    for (const child of node.children) visit(child)
  }
  visit(root)

  const declarations: Record<string, string> = Object.create(null)
  if (elementNamespaces.has("")) {
    if ((scope[""] ?? "") !== "") declarations.xmlns = scope[""] = ""
  } else {
    const preferred = prefixes?.[""]
    if (preferred !== undefined && preferred !== "" && elementNamespaces.has(preferred) && scope[""] !== preferred) {
      declarations.xmlns = scope[""] = preferred
    }
  }
  const defaultNamespace = scope[""] ?? ""

  const assigned = new Map<string, string>()
  const taken = new Set<string>()
  const declare = (prefix: string, namespace: string) => {
    declarations[`xmlns:${prefix}`] = scope[prefix] = namespace
    return prefix
  }
  const prefixFor = (namespace: string): string => {
    if (namespace === XML_NAMESPACE) return "xml"
    let prefix = assigned.get(namespace)
    if (prefix !== undefined) return prefix
    for (const candidate of Object.keys(scope)) {
      if (candidate !== "" && scope[candidate] === namespace) {
        prefix = candidate
        break
      }
    }
    if (prefix === undefined && prefixes !== undefined) {
      for (const candidate of Object.keys(prefixes)) {
        if (candidate !== "" && prefixes[candidate] === namespace && !taken.has(candidate)) {
          prefix = declare(candidate, namespace)
          break
        }
      }
    }
    const free = (candidate: string) =>
      !(candidate in scope) && !taken.has(candidate) && (prefixes === undefined || !Object.hasOwn(prefixes, candidate))
    if (prefix === undefined && namespace === XSI_NAMESPACE && free("xsi")) prefix = declare("xsi", namespace)
    for (let i = 1; prefix === undefined; i++) if (free(`ns${i}`)) prefix = declare(`ns${i}`, namespace)
    assigned.set(namespace, prefix)
    taken.add(prefix)
    return prefix
  }
  for (const namespace of order) {
    if (namespace !== "" && (namespace !== defaultNamespace || attributeNamespaces.has(namespace))) {
      prefixFor(namespace)
    }
  }

  const qualify = (namespace: string, localName: string, isAttribute: boolean) =>
    namespace === "" || (!isAttribute && namespace === defaultNamespace)
      ? localName
      : `${prefixFor(namespace)}:${localName}`

  // Only the root declares namespaces, so every element it builds shares them
  const namespaces: Xml.Namespaces = { declarations: scope, parent: undefined }
  const build = (node: OutNode, isRoot: boolean): Xml.Element => {
    if (node._tag === "Raw") return placeRaw(node.element, scope)
    const attributes: Record<string, string> = Object.create(null)
    if (isRoot) Object.assign(attributes, declarations)
    for (const attribute of node.attributes) {
      attributes[qualify(attribute.namespace, attribute.localName, true)] = attribute.value
    }
    return {
      name: qualify(node.namespace, node.localName, false),
      attributes,
      children: node.children.map((child) => typeof child === "string" ? child : build(child, false)),
      namespace: node.namespace,
      localName: node.localName,
      namespaces
    }
  }
  return build(root, true)
}

// Declares the bindings a raw element was decoded with that are bound
// differently where it is written, so that its names and any qualified names in
// its content keep their namespaces
function placeRaw(element: NamespacedElement, scope: Readonly<Record<string, string>>): Xml.Element {
  let extra: Record<string, string> | undefined
  const own = flatten(element.namespaces)
  if ((own[""] ?? "") !== (scope[""] ?? "") && element.attributes.xmlns === undefined) {
    ;(extra ??= Object.create(null) as Record<string, string>).xmlns = own[""] ?? ""
  }
  for (const prefix of Object.keys(own)) {
    if (prefix === "" || prefix === "xml" || own[prefix] === scope[prefix]) continue
    if (element.attributes[`xmlns:${prefix}`] === undefined) {
      ;(extra ??= Object.create(null) as Record<string, string>)[`xmlns:${prefix}`] = own[prefix]
    }
  }
  if (extra === undefined) return element
  return { ...element, attributes: Object.assign(extra, element.attributes) }
}

// Every binding in a scope, as a map from prefix to namespace. Outer
// declarations are copied first, so that the nearest declaration of a prefix
// wins and prefixes keep the order they were first declared in.
function flatten(namespaces: Xml.Namespaces): Record<string, string> {
  const chain: Array<Xml.Namespaces> = []
  for (let scope: Xml.Namespaces | undefined = namespaces; scope !== undefined; scope = scope.parent) chain.push(scope)
  const out: Record<string, string> = Object.create(null)
  for (let i = chain.length - 1; i >= 0; i--) Object.assign(out, chain[i].declarations)
  return out
}
