import * as Pipeable from "../../Pipeable.ts"
import type * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import * as SchemaParser from "../../SchemaParser.ts"
import type { Simplify } from "../../Struct.ts"

/** @internal */
export const TypeId = "~effect/Schema/Schema"

const Rebuild = Symbol()
const RebuildInput = Symbol()

const SchemaProto = {
  [TypeId]: TypeId,
  get make() {
    const value = SchemaParser.make(this as any)
    Object.defineProperty(this, "make", { value, enumerable: true })
    return value
  },
  get makeEffect() {
    const value = SchemaParser.makeEffect(this as any)
    Object.defineProperty(this, "makeEffect", { value, enumerable: true })
    return value
  },
  get makeOption() {
    const value = SchemaParser.makeOption(this as any)
    Object.defineProperty(this, "makeOption", { value, enumerable: true })
    return value
  },
  pipe() {
    return Pipeable.pipeArguments(this, arguments)
  },
  annotate(this: Schema.Top, annotations: Schema.Annotations.Annotations) {
    return this.rebuild(SchemaAST.annotate(this.ast, annotations))
  },
  annotateKey(this: Schema.Top, annotations: Schema.Annotations.Key<unknown>) {
    return this.rebuild(SchemaAST.annotateKey(this.ast, annotations))
  },
  check(this: Schema.Top, ...checks: readonly [SchemaAST.Check<unknown>, ...Array<SchemaAST.Check<unknown>>]) {
    return this.rebuild(SchemaAST.appendChecks(this.ast, checks))
  },
  rebuild(this: { readonly [RebuildInput]?: object }, ast: SchemaAST.AST) {
    return makeSchema(ast, this[RebuildInput])
  }
}

// Only schemas with a specialized builder use this method. Schema.make may
// receive private symbols via object spread, so the prototype selects the method.
const RebuildProto = {
  __proto__: SchemaProto,
  rebuild<A extends SchemaAST.AST, Input>(
    this: { readonly [Rebuild]: (ast: A, input: Input) => Schema.Constraint; readonly [RebuildInput]: Input },
    ast: A
  ) {
    const build = this[Rebuild]
    return build(ast, this[RebuildInput])
  }
}

// Arrays and wrappers share their builder so each schema only needs to store
// its original input. The common rebuild method need not reference either builder.
const ArrayProto = {
  __proto__: SchemaProto,
  rebuild(this: { readonly [RebuildInput]: Schema.Constraint }, ast: SchemaAST.Arrays) {
    return makeArray(ast, this[RebuildInput])
  }
}
const WrapperProto = {
  __proto__: SchemaProto,
  rebuild(this: { readonly [RebuildInput]: Schema.Constraint }, ast: SchemaAST.AST) {
    return makeWrapper(ast, this[RebuildInput])
  }
}

function createSchema(proto: object) {
  function Schema() {}
  return Object.setPrototypeOf(Schema, proto)
}

// Keep the original constructor and input together. Inherited rebuilds must ignore
// fields overridden by subclasses and retain the original mapping methods.
// Literal and decodeTo can use the defining schema itself as input. They only
// read the fixed fields they copied, so retaining the options object is redundant.
function finish<S extends Schema.Constraint, Input>(
  self: any,
  ast: S["ast"],
  input: Input,
  build: (ast: S["ast"], input: Input) => S
): S {
  self[Rebuild] = build
  self[RebuildInput] = input
  self.ast = ast
  return self
}

/** @internal */
export function makeLiteral<L extends SchemaAST.LiteralValue>(
  ast: SchemaAST.Literal,
  options: Pick<Schema.Literal<L>, "literal" | "transform">
): Schema.Literal<L> {
  const self = createSchema(RebuildProto)
  self.literal = options.literal
  self.transform = options.transform
  return finish(self, ast, self, makeLiteral)
}

function mapFields<Fields extends Schema.Struct.Fields, To extends Schema.Struct.Fields>(
  this: Schema.Struct<Fields>,
  f: (fields: Fields) => To,
  options?: {
    readonly unsafePreserveChecks?: boolean | undefined
  } | undefined
): Schema.Struct<To> {
  const fields = f(this.fields)
  return makeStruct(SchemaAST.struct(fields, options?.unsafePreserveChecks ? this.ast.checks : undefined), fields)
}

/** @internal */
export function makeStruct<Fields extends Schema.Struct.Fields>(
  ast: SchemaAST.Objects,
  fields: Fields
): Schema.Struct<Fields> {
  const self = createSchema(RebuildProto)
  self.fields = fields
  self.mapFields = mapFields
  return finish(self, ast, fields, makeStruct)
}

/** @internal */
export function makeWrapper<S extends Schema.Constraint & { readonly schema: Schema.Constraint }>(
  ast: S["ast"],
  schema: S["schema"]
): S {
  const self = createSchema(WrapperProto)
  self.schema = schema
  self[RebuildInput] = schema
  self.ast = ast
  return self
}

interface LazySchema<A, Input, S> {
  readonly ast: A
  readonly input: Input
  readonly make: (ast: A, input: Input) => S
  value: S | undefined
}

// Keep schema enumerable. Cache on the shared input so a rebuilt or frozen
// wrapper sees the same inner schema, regardless of which one is read first.
const schemaDescriptor = {
  configurable: true,
  enumerable: true,
  get<A, Input, S>(this: { readonly [RebuildInput]: LazySchema<A, Input, S> }) {
    const state = this[RebuildInput]
    return state.value ??= state.make(state.ast, state.input)
  }
}

/** @internal */
export function makeLazyWrapper<
  S extends Schema.Constraint & { readonly schema: Schema.Constraint },
  A extends SchemaAST.AST,
  Input
>(
  ast: S["ast"],
  state: LazySchema<A, Input, S["schema"]>
): S {
  const self = createSchema(RebuildProto)
  Object.defineProperty(self, "schema", schemaDescriptor)
  return finish(self, ast, state, makeLazyWrapper)
}

/** @internal */
export function makeArray<S extends Schema.Constraint>(ast: SchemaAST.Arrays, value: S): Schema.$Array<S> {
  const self = createSchema(ArrayProto)
  self.value = value
  self[RebuildInput] = value
  self.ast = ast
  return self
}

function mapElements<Elements extends Schema.Tuple.Elements, To extends Schema.Tuple.Elements>(
  this: Schema.Tuple<Elements>,
  f: (elements: Elements) => To,
  options?: {
    readonly unsafePreserveChecks?: boolean | undefined
  } | undefined
): Schema.Tuple<Simplify<Readonly<To>>> {
  const elements = f(this.elements)
  return makeTuple(SchemaAST.tuple(elements, options?.unsafePreserveChecks ? this.ast.checks : undefined), elements)
}

/** @internal */
export function makeTuple<Elements extends Schema.Tuple.Elements>(
  ast: SchemaAST.Arrays,
  elements: Elements
): Schema.Tuple<Elements> {
  const self = createSchema(RebuildProto)
  self.elements = elements
  self.mapElements = mapElements
  return finish(self, ast, elements, makeTuple)
}

function mapMembers<Members extends ReadonlyArray<Schema.Constraint>, To extends ReadonlyArray<Schema.Constraint>>(
  this: Schema.Union<Members>,
  f: (members: Members) => To,
  options?: {
    readonly unsafePreserveChecks?: boolean | undefined
  } | undefined
): Schema.Union<Simplify<Readonly<To>>> {
  const members = f(this.members)
  return makeUnion(
    SchemaAST.union(members, this.ast.options, options?.unsafePreserveChecks ? this.ast.checks : undefined),
    members
  )
}

/** @internal */
export function makeUnion<Members extends ReadonlyArray<Schema.Constraint>>(
  ast: SchemaAST.Union<Members[number]["ast"]>,
  members: Members
): Schema.Union<Members> {
  const self = createSchema(RebuildProto)
  self.members = members
  self.mapMembers = mapMembers
  return finish(self, ast, members, makeUnion)
}

/** @internal */
export function makeDecodeTo<To extends Schema.Constraint, From extends Schema.Constraint, RD, RE>(
  ast: To["ast"],
  options: { readonly from: From; readonly to: To }
): Schema.decodeTo<To, From, RD, RE> {
  const self = createSchema(RebuildProto)
  self.from = options.from
  self.to = options.to
  return finish<Schema.decodeTo<To, From, RD, RE>, typeof options>(self, ast, self, makeDecodeTo)
}

/** @internal */
export function makeSchema<S extends Schema.Constraint>(ast: S["ast"], fields?: object): S {
  const self = createSchema(SchemaProto)
  if (fields) {
    Object.assign(self, fields)
    self[RebuildInput] = fields
  }
  self.ast = ast
  return self
}

/** @internal */
export function make<S extends Schema.Constraint>(ast: S["ast"], options?: object): S {
  // Only public callers can supply keys that cannot be assigned to a function.
  if (
    options &&
    (Object.hasOwn(options, "name") || Object.hasOwn(options, "length") || Object.hasOwn(options, "__proto__"))
  ) {
    const self = createSchema(RebuildProto)
    Object.defineProperties(self, Object.getOwnPropertyDescriptors({ ...options }))
    return finish<S, object>(self, ast, options, make)
  }
  return makeSchema(ast, options)
}
