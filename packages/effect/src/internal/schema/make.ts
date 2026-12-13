import * as Pipeable from "../../Pipeable.ts"
import type * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import * as SchemaParser from "../../SchemaParser.ts"

/** @internal */
export const TypeId = "~effect/Schema/Schema"

const RebuildOptions = Symbol()
const RebuildLiterals = Symbol()
const RebuildArray = Symbol()
const RebuildWrapper = Symbol()
const RebuildCollection = Symbol()
const CollectionInput = Symbol()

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
  rebuild(this: Schema.Top, ast: SchemaAST.AST) {
    // Generic options take precedence over private symbols copied via object spread.
    // null marks a plain schema with no options, undefined a specialized constructor.
    const options = (this as any)[RebuildOptions]
    if (options === null) return finish(createSchema(), ast)
    if (options !== undefined) return make(ast, options)
    const value = (this as any)[RebuildArray]
    if (value !== undefined) return makeArray(ast as SchemaAST.Arrays, value)
    const schema = (this as any)[RebuildWrapper]
    if (schema !== undefined) return makeWrapper(ast, schema)
    const rebuild = (this as any)[RebuildCollection]
    if (rebuild !== undefined) return rebuild(ast, (this as any)[CollectionInput])
    const literals = (this as any)[RebuildLiterals]
    return literals === undefined
      ? finish(createSchema(), ast)
      : makeLiterals(ast as SchemaAST.Union<SchemaAST.Literal>, literals)
  }
}

function createSchema() {
  function Schema() {}
  return Object.setPrototypeOf(Schema, SchemaProto)
}

function finish<S extends Schema.Constraint>(self: any, ast: S["ast"], options?: object): S {
  self[RebuildOptions] = options ?? null
  self.ast = ast
  return self
}

// Built-in constructors know their option keys. Keep the options for rebuilds without
// checking for reserved function properties or enumerating the keys on every construction.
/** @internal */
export function makeLiteral<L extends SchemaAST.LiteralValue>(
  ast: SchemaAST.Literal,
  options: Pick<Schema.Literal<L>, "literal" | "transform">
): Schema.Literal<L> {
  const self = createSchema()
  self.literal = options.literal
  self.transform = options.transform
  return finish(self, ast, options)
}

// Keep members enumerable and assignable without allocating a getter per schema.
const literalMembers = {
  enumerable: true,
  configurable: true,
  get(this: any) {
    return this[RebuildLiterals].getMembers()
  },
  set(this: any, value: unknown) {
    Object.defineProperty(this, "members", { value, writable: true, enumerable: true, configurable: true })
  }
}

/** @internal */
export function makeLiterals<L extends ReadonlyArray<SchemaAST.LiteralValue>>(
  ast: SchemaAST.Union<SchemaAST.Literal>,
  options: Pick<Schema.Literals<L>, "literals" | "mapMembers" | "pick" | "transform"> & {
    readonly getMembers: () => Schema.Literals<L>["members"]
  }
): Schema.Literals<L> {
  const self = createSchema()
  self.literals = options.literals
  Object.defineProperty(self, "members", literalMembers)
  self.mapMembers = options.mapMembers
  self.pick = options.pick
  self.transform = options.transform
  // A generic rebuild would copy getMembers instead of exposing members.
  self[RebuildLiterals] = options
  self.ast = ast
  return self
}

/** @internal */
export function makeStruct<Fields extends Schema.Struct.Fields>(
  ast: SchemaAST.Objects,
  fields: Fields,
  mapFields: Schema.Struct<Fields>["mapFields"],
  rebuild: (ast: SchemaAST.Objects, fields: Fields) => Schema.Struct<Fields>
): Schema.Struct<Fields> {
  const self = createSchema()
  self.fields = fields
  self.mapFields = mapFields
  self[CollectionInput] = fields
  self[RebuildCollection] = rebuild
  self.ast = ast
  return self
}

/** @internal */
export function makeWrapper<S extends Schema.Constraint & { readonly schema: Schema.Constraint }>(
  ast: S["ast"],
  schema: S["schema"]
): S {
  const self = createSchema()
  self.schema = schema
  self[RebuildWrapper] = schema
  self.ast = ast
  return self
}

/** @internal */
export function makeArray<S extends Schema.Constraint>(ast: SchemaAST.Arrays, value: S): Schema.$Array<S> {
  const self = createSchema()
  self.value = value
  self[RebuildArray] = value
  self.ast = ast
  return self
}

/** @internal */
export function makeTuple<Elements extends Schema.Tuple.Elements>(
  ast: SchemaAST.Arrays,
  elements: Elements,
  mapElements: Schema.Tuple<Elements>["mapElements"],
  rebuild: (ast: SchemaAST.Arrays, elements: Elements) => Schema.Tuple<Elements>
): Schema.Tuple<Elements> {
  const self = createSchema()
  self.elements = elements
  self.mapElements = mapElements
  self[CollectionInput] = elements
  self[RebuildCollection] = rebuild
  self.ast = ast
  return self
}

/** @internal */
export function makeUnion<Members extends ReadonlyArray<Schema.Constraint>>(
  ast: SchemaAST.Union<Members[number]["ast"]>,
  members: Members,
  mapMembers: Schema.Union<Members>["mapMembers"],
  rebuild: (ast: SchemaAST.Union<Members[number]["ast"]>, members: Members) => Schema.Union<Members>
): Schema.Union<Members> {
  const self = createSchema()
  self.members = members
  self.mapMembers = mapMembers
  self[CollectionInput] = members
  self[RebuildCollection] = rebuild
  self.ast = ast
  return self
}

/** @internal */
export function makeDecodeTo<To extends Schema.Constraint, From extends Schema.Constraint, RD, RE>(
  ast: To["ast"],
  from: From,
  to: To
): Schema.decodeTo<To, From, RD, RE> {
  const self = createSchema()
  self.from = from
  self.to = to
  return finish<Schema.decodeTo<To, From, RD, RE>>(self, ast, { from, to })
}

/** @internal */
export function make<S extends Schema.Constraint>(ast: S["ast"], options?: object): S {
  const self = createSchema()
  if (
    options &&
    (Object.hasOwn(options, "name") || Object.hasOwn(options, "length") || Object.hasOwn(options, "__proto__"))
  ) {
    Object.defineProperties(self, Object.getOwnPropertyDescriptors({ ...options }))
  } else {
    Object.assign(self, options)
  }
  return finish(self, ast, options)
}
