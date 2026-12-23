import * as Pipeable from "../../Pipeable.ts"
import type * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import * as SchemaParser from "../../SchemaParser.ts"
import type { Simplify } from "../../Struct.ts"

/** @internal */
export const TypeId = "~effect/Schema/Schema"

const RebuildInput = Symbol()
const RebuildExtra = Symbol()

/** @internal */
export const assignOptions = <A extends object, B extends object>(self: A, options: B): A & B => {
  Object.assign(self, options)
  Object.defineProperty(self, RebuildExtra, { value: options, writable: true, configurable: true })
  return self as A & B
}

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
  }
}

// Rebuild from the defining schema's input even when a subclass overrides a field.
function makeBuilder<Input>(initialize: (self: any, input: Input) => Input) {
  const proto = {
    __proto__: SchemaProto,
    rebuild(this: { readonly [RebuildInput]?: Input; readonly [RebuildExtra]?: object }, ast: SchemaAST.AST) {
      const schema = make(ast, this[RebuildInput])
      const extra = this[RebuildExtra]
      if (extra !== undefined) {
        assignOptions(schema, extra)
      }
      return schema
    }
  }

  function make(ast: SchemaAST.AST, input?: Input) {
    function Schema() {}
    const self = Object.setPrototypeOf(Schema, proto)
    if (input != null) self[RebuildInput] = initialize(self, input)
    self.ast = ast
    return self
  }

  return make
}

/** @internal */
export const makeLiteral: <L extends SchemaAST.LiteralValue>(
  ast: SchemaAST.Literal,
  options: Pick<Schema.Literal<L>, "literal" | "transform">
) => Schema.Literal<L> = makeBuilder((self, options) => {
  self.literal = options.literal
  self.transform = options.transform
  return self
})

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
export const makeStruct: <Fields extends Schema.Struct.Fields>(
  ast: SchemaAST.Objects,
  fields: Fields
) => Schema.Struct<Fields> = makeBuilder((self, fields) => {
  self.fields = fields
  self.mapFields = mapFields
  return fields
})

/** @internal */
export const makeWrapper: <S extends Schema.Constraint & { readonly schema: Schema.Constraint }>(
  ast: S["ast"],
  schema: S["schema"]
) => S = makeBuilder((self, schema) => {
  self.schema = schema
  return schema
})

interface LazySchema<A, Input, S> {
  readonly ast: A
  readonly input: Input
  readonly make: (ast: A, input: Input) => S
  value: S | undefined
}

// Cache on the shared input so rebuilt and frozen wrappers see the same inner schema.
const schemaDescriptor = {
  configurable: true,
  enumerable: true,
  get<A, Input, S>(this: { readonly [RebuildInput]: LazySchema<A, Input, S> }) {
    const state = this[RebuildInput]
    return state.value ??= state.make(state.ast, state.input)
  }
}

/** @internal */
export const makeLazyWrapper: <
  S extends Schema.Constraint & { readonly schema: Schema.Constraint },
  A extends SchemaAST.AST,
  Input
>(
  ast: S["ast"],
  state: LazySchema<A, Input, S["schema"]>
) => S = makeBuilder((self, state) => {
  Object.defineProperty(self, "schema", schemaDescriptor)
  return state
})

/** @internal */
export const makeArray: <S extends Schema.Constraint>(ast: SchemaAST.Arrays, value: S) => Schema.$Array<S> =
  makeBuilder((self, value) => {
    self.value = value
    return value
  })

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
export const makeTuple: <Elements extends Schema.Tuple.Elements>(
  ast: SchemaAST.Arrays,
  elements: Elements
) => Schema.Tuple<Elements> = makeBuilder((self, elements) => {
  self.elements = elements
  self.mapElements = mapElements
  return elements
})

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
export const makeUnion: <Members extends ReadonlyArray<Schema.Constraint>>(
  ast: SchemaAST.Union<Members[number]["ast"]>,
  members: Members
) => Schema.Union<Members> = makeBuilder((self, members) => {
  self.members = members
  self.mapMembers = mapMembers
  return members
})

/** @internal */
export const makeDecodeTo: <To extends Schema.Constraint, From extends Schema.Constraint, RD, RE>(
  ast: To["ast"],
  options: { readonly from: From; readonly to: To }
) => Schema.decodeTo<To, From, RD, RE> = makeBuilder((self, options) => {
  self.from = options.from
  self.to = options.to
  return self
})

/** @internal */
export const makeLazyTo: <To extends Schema.Constraint, From extends Schema.Constraint, Input>(
  ast: To["ast"],
  state: LazySchema<To["ast"], Input, To> & { readonly from: From }
) => Schema.decodeTo<To, From> = makeBuilder((self, state) => {
  self.from = state.from
  Object.defineProperty(self, "to", schemaDescriptor)
  return state
})

/** @internal */
export const makeSchema: <S extends Schema.Constraint>(ast: S["ast"], fields?: object) => S = makeBuilder(
  (self, fields) => {
    Object.assign(self, fields)
    return fields
  }
)

/** @internal */
export const make: typeof makeSchema = makeBuilder((self, options) => {
  // Only public callers can supply keys that cannot be assigned to a function.
  if (Object.hasOwn(options, "name") || Object.hasOwn(options, "length") || Object.hasOwn(options, "__proto__")) {
    Object.defineProperties(self, Object.getOwnPropertyDescriptors({ ...options }))
  } else {
    Object.assign(self, options)
  }
  return options
})
