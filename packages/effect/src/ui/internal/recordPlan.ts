/** @internal */
import * as Option from "../../Option.ts"
import * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import type { Entity, Projection } from "./queryRecords.ts"
import { holdsRedacted } from "./schemaRedact.ts"

export const absent = Symbol("absent")
export const missing = Symbol("missing")
export const deleted = Symbol("deleted")
export const unavailable = (value: unknown) => value === missing || value === deleted

// A plan walks only the type-side containers between the root and a placement.
// The same walk splits a response into references and reconstructs a masked view.
export interface Shape {
  readonly record?: Entity | undefined
  readonly fields: ReadonlyArray<Field>
  readonly make: (values: any, previous: any, alternate?: any) => any
}

export interface Field {
  readonly key: string
  readonly walk: Walk
  readonly optional: boolean
}

export type Visit = ((shape: Shape, value: any, previous: any, alternate?: any) => any) & { splitting?: boolean }
export type Walk = (input: any, visit: Visit, previous?: any, alternate?: any) => any

const leaf: Walk = (value) => value

export const object = (shape: Shape, input: any, visit: Visit, previous?: any, alternate?: any): any => {
  const out: Record<string, unknown> = {}
  for (const { key, walk, optional } of shape.fields) {
    if (!Object.hasOwn(input, key)) {
      if (optional) continue
      return missing
    }
    const value = walk(input[key], visit, previous?.[key], alternate?.[key])
    if (value === deleted && optional) continue
    if (unavailable(value)) return value
    out[key] = value
  }
  return shape.make(out, previous, alternate)
}

const array = (child: Walk): Walk => {
  // The request's skeleton keeps deleted positions. Remember where survivors
  // landed so a subsequent deletion or field update reuses the correct row.
  const positions = new WeakMap<ReadonlyArray<unknown>, Array<number>>()
  return (input, visit, previous, alternate) => {
    const prior = positions.get(previous)
    const other = alternate && positions.get(alternate)
    const out = []
    let shifted: Array<number> | undefined
    let same = previous != null
    let sameAlternate = alternate != null
    for (let i = 0; i < input.length; i++) {
      const next = child(input[i], visit, previous?.[prior?.[i] ?? i], alternate?.[other?.[i] ?? i])
      if (next === missing) return missing
      if (next === deleted) continue
      if (i !== out.length) (shifted ??= [])[i] = out.length
      if (next !== previous?.[out.length]) same = false
      if (next !== alternate?.[out.length]) sameAlternate = false
      out.push(next)
    }
    if (same && previous.length === out.length) return previous
    if (sameAlternate && alternate.length === out.length) return alternate
    if (shifted) positions.set(out, shifted)
    return out
  }
}

const option = (child: Walk): Walk => (input, visit, previous, alternate) => {
  if (Option.isNone(input)) return input
  const next = child(input.value, visit, previous?.value, alternate?.value)
  if (next === missing) return missing
  if (next === deleted) return Option.none()
  if (previous?._tag === "Some" && previous.value === next) return previous
  if (alternate?._tag === "Some" && alternate.value === next) return alternate
  return Option.some(next)
}

interface Node extends Schema.Top {
  readonly fields?: Readonly<Record<string, Node>>
  readonly schema?: Node
  readonly members?: ReadonlyArray<Node>
  readonly value?: Node
  readonly to?: Node
}

export const compile = (
  root: Schema.Top,
  projections: ReadonlyArray<Projection>,
  register: (record: Entity) => Map<string, boolean>
): Walk => {
  const wanted = new Map(projections.map((p) => [p.schema, p.record]))
  const unused = new Set(wanted.keys())
  if (wanted.size !== projections.length) throw new Error("duplicate projection")
  const stack = new Set<Schema.Top>()
  // A descriptor can occur more than once. Before treating an unsupported
  // container as opaque, check its type side even for already used descriptors.
  const requested = new Set(projections.map(({ schema }) => SchemaAST.getContextOwner(schema.ast)))
  const checked = new Set<SchemaAST.AST>()
  const checkLeaf = (ast: SchemaAST.AST, path: string) => {
    if (checked.has(ast)) return
    if (requested.has(SchemaAST.getContextOwner(ast))) throw new Error(path + " contains an unsupported projection")
    checked.add(ast)
    if (ast._tag === "Suspend") checkLeaf(ast.thunk(), path)
    else if ("recur" in ast) {
      ast.recur((child) => {
        checkLeaf(child, path)
        return child
      })
    }
  }
  const visit = (schema: Node, path: string, target?: Entity): Walk => {
    if (stack.has(schema)) throw new Error(path + " is recursive")
    const match = wanted.get(schema)
    if (match) unused.delete(schema)
    if (match && target && match !== target) throw new Error(path + " has conflicting targets")
    const record = match ?? target
    const ast = schema.ast
    if (
      schema.schema &&
      (SchemaAST.isOptional(ast) || Schema.toType(schema.schema).ast === ast ||
        Schema.toCodecJson(schema.schema).ast === ast)
    ) return visit(schema.schema, path, record)
    if (schema.members) {
      const types = schema.members.filter((s) => s.ast._tag !== "Null" && s.ast._tag !== "Undefined")
      if (types.length === 1) {
        const walk = visit(types[0], path, record)
        if (walk === leaf || schema.members.length === 1) return walk
        const empty = schema.members.some((s) => s.ast._tag === "Null") ? null : undefined
        return (input, f, p, a) => {
          if (input == null) return input
          const next = walk(input, f, p, a)
          return next === deleted ? empty : next
        }
      }
    }
    if (ast._tag === "Declaration" && (ast.annotations?.representation as any)?.id === "effect/schema/Option") {
      const item = schema.value ?? schema.to?.value
      if (item) {
        const walk = visit(item, path + ".some", record)
        return walk === leaf ? leaf : option(walk)
      }
    }
    if (ast._tag === "Arrays" && schema.value && ast.elements.length === 0) {
      const walk = visit(schema.value, path + "[]", record)
      return walk === leaf ? leaf : array(walk)
    }
    if (!schema.fields || (ast._tag !== "Objects" && ast._tag !== "Declaration")) {
      if (record) throw new Error(path + " is not a supported projection")
      if (requested.size) checkLeaf(ast, path)
      return leaf
    }
    stack.add(schema)
    const policies = record && register(record)
    const fields: Array<Field> = []
    for (const [key, field] of Object.entries(schema.fields)) {
      const ref = record?.refs[key]
      const walk = visit(field, path + "." + key, ref)
      if (record && !ref && walk !== leaf) throw new Error(path + "." + key + " needs a reference")
      if (policies && !ref) {
        const secret = holdsRedacted(field.ast)
        if (policies.has(key) && policies.get(key) !== secret) throw new Error(path + "." + key + " changes redaction")
        policies.set(key, secret)
      }
      fields.push({ key, walk, optional: SchemaAST.isOptional(field.ast) })
    }
    stack.delete(schema)
    if (!record && fields.every((f) => f.walk === leaf)) return leaf
    if (record && !record.keys.every((k) => Object.hasOwn(schema.fields!, k))) {
      throw new Error(path + " lacks its identity")
    }
    const matches = (values: any, previous: any) =>
      previous && Object.keys(previous).length === Object.keys(values).length &&
      fields.every(({ key }) =>
        values[key] === previous[key] && Object.hasOwn(values, key) === Object.hasOwn(previous, key)
      )
    const shape: Shape = {
      record,
      fields,
      make: (values, previous, alternate) => {
        if (matches(values, previous)) return previous
        if (matches(values, alternate)) return alternate
        try {
          const out = schema.make(values)
          return Object.keys(out as object).every((key) => Object.hasOwn(values, key)) ? out : missing
        } catch {
          return missing
        }
      }
    }
    if (record) return (input, f, p, a) => f(shape, input, p, a)
    // During splitting, child references are not valid domain objects.
    return (input, f, p, a) => object(f.splitting ? { fields, make: (values) => values } : shape, input, f, p, a)
  }
  const walk = visit(root, "$")
  if (unused.size) throw new Error("unused or unsupported projection at $")
  return walk
}
