import * as Pipeable from "../../Pipeable.ts"
import type * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import * as SchemaParser from "../../SchemaParser.ts"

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
  return finish(self, ast, options, makeLiteral)
}

/** @internal */
export function makeLiterals<L extends ReadonlyArray<SchemaAST.LiteralValue>>(
  ast: SchemaAST.Union<SchemaAST.Literal>,
  options: Pick<Schema.Literals<L>, "literals" | "members" | "mapMembers" | "pick" | "transform">
): Schema.Literals<L> {
  const self = createSchema(RebuildProto)
  self.literals = options.literals
  self.members = options.members
  self.mapMembers = options.mapMembers
  self.pick = options.pick
  self.transform = options.transform
  return finish(self, ast, options, makeLiterals)
}

/** @internal */
export function makeStruct<Fields extends Schema.Struct.Fields>(
  ast: SchemaAST.Objects,
  fields: Fields,
  mapFields: Schema.Struct<Fields>["mapFields"],
  build: (ast: SchemaAST.Objects, fields: Fields) => Schema.Struct<Fields>
): Schema.Struct<Fields> {
  const self = createSchema(RebuildProto)
  self.fields = fields
  self.mapFields = mapFields
  return finish(self, ast, fields, build)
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

/** @internal */
export function makeArray<S extends Schema.Constraint>(ast: SchemaAST.Arrays, value: S): Schema.$Array<S> {
  const self = createSchema(ArrayProto)
  self.value = value
  self[RebuildInput] = value
  self.ast = ast
  return self
}

/** @internal */
export function makeTuple<Elements extends Schema.Tuple.Elements>(
  ast: SchemaAST.Arrays,
  elements: Elements,
  mapElements: Schema.Tuple<Elements>["mapElements"],
  build: (ast: SchemaAST.Arrays, elements: Elements) => Schema.Tuple<Elements>
): Schema.Tuple<Elements> {
  const self = createSchema(RebuildProto)
  self.elements = elements
  self.mapElements = mapElements
  return finish(self, ast, elements, build)
}

/** @internal */
export function makeUnion<Members extends ReadonlyArray<Schema.Constraint>>(
  ast: SchemaAST.Union<Members[number]["ast"]>,
  members: Members,
  mapMembers: Schema.Union<Members>["mapMembers"],
  build: (ast: SchemaAST.Union<Members[number]["ast"]>, members: Members) => Schema.Union<Members>
): Schema.Union<Members> {
  const self = createSchema(RebuildProto)
  self.members = members
  self.mapMembers = mapMembers
  return finish(self, ast, members, build)
}

/** @internal */
export function makeDecodeTo<To extends Schema.Constraint, From extends Schema.Constraint, RD, RE>(
  ast: To["ast"],
  options: { readonly from: From; readonly to: To }
): Schema.decodeTo<To, From, RD, RE> {
  const self = createSchema(RebuildProto)
  self.from = options.from
  self.to = options.to
  return finish<Schema.decodeTo<To, From, RD, RE>, typeof options>(self, ast, options, makeDecodeTo)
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
