/**
 * Shares Command changes across request-cached copies of a record. Using the
 * annotated Schema in a query's success opts it in. Reads, eviction and
 * freshness stay request-based. Fetches never populate other requests.
 *
 * Records can appear under struct and class fields, arrays, tuples, nullable
 * or optional fields and `Schema.Option`. Unsupported wrappers report
 * `UnsupportedEntity` at registration. A flattened artist name needs its own
 * invalidation. To follow a rename, include the annotated artist instead.
 *
 * A record write preserves each request's freshness deadline. A fetch
 * already in flight gets the write overlaid and is marked stale. For a
 * stream still opening, only the first emission gets the overlay. Later
 * fetches and emissions remain authoritative. Avoid relative optimistic
 * changes over streams that can echo a mutation before its Command completes.
 *
 * **Example** (Holding a copy across searches)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Command, Query, QueryEntity } from "effect/ui"
 *
 * const Album = QueryEntity.make("Album", {
 *   schema: Schema.Struct({ id: Schema.String, title: Schema.String, copies: Schema.Number }),
 *   key: "id"
 * })
 * const Card = QueryEntity.pick(Album, "copies")
 * class Search extends Query.Service<Search>()("Search", {
 *   args: { q: Schema.String }, success: Schema.Array(Card), staleTime: "1 minute"
 * }) {}
 * class Hold extends Command.Service<Hold>()("Hold", {
 *   args: { id: Schema.String },
 *   success: Album,
 *   optimistic: ({ id }) => [QueryEntity.patch(Album, id, { copies: n => n - 1 })],
 *   writes: album => [QueryEntity.set(Album, album)]
 * }) {}
 * const patches = [QueryEntity.patch(Album, "a", { copies: n => n - 1 })]
 * const rows = Query.applyPatches(patches, Search, { q: "jazz" }, [{ id: "a", copies: 2 }])
 * rows[0].copies // => 1
 * ```
 *
 * @stability experimental
 * @since 4.2.4
 */
import * as Schema from "../Schema.ts"
import * as AST from "../SchemaAST.ts"
import { enableEntities } from "./internal/queryCore.ts"
import { id as idOf, identity, keyOf, operations, prefixOf, type Selection } from "./internal/queryEntities.ts"
import type * as Query from "./Query.ts"

type Shape = Schema.Top & { readonly fields: Schema.Struct.Fields }
type KeyField<S extends Shape> = {
  [P in keyof S["fields"] & string]: S["fields"][P]["~type.optionality"] extends "required"
    ? S["fields"][P]["Type"] extends Schema.Json ? P : never
    : never
}[keyof S["fields"] & string]
type Key = string | readonly [string, ...Array<string>]
type Keys<K extends Key> = K extends string ? K : K[number]
type Entity = Shape & { readonly [identity]: Key }
type Fields<S extends Entity> = S["fields"]
type Id<S extends Entity> = S[typeof identity] extends infer K extends Key
  ? K extends string ? S["Type"][K & keyof S["Type"]]
  : { readonly [I in keyof K]: S["Type"][K[I] & keyof S["Type"]] }
  : never

const selection = (schema: Entity) => schema.ast.annotations![identity] as Selection

/**
 * Annotates a struct or Schema class with a record name and its identifying
 * field or ordered tuple of fields. Reuse this Schema and its selections in
 * each query that should follow writes within one cache.
 *
 * **Gotchas**
 *
 * Use a cache per tenant or include the tenant in the key. Key fields must be
 * required and have JSON values. Use a plain struct for historical records
 * that should stay unchanged.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const make = <S extends Shape, const K extends Key>(name: string, options: {
  readonly schema: S
  readonly key: K & (KeyField<S> | ReadonlyArray<KeyField<S>>)
}): S["Rebuild"] & { readonly fields: S["fields"]; readonly [identity]: K } => {
  enableEntities(operations)
  const { schema } = options
  const key: Key = options.key
  const keys = typeof key === "string" ? [key] : key
  const info: Selection = {
    prefix: prefixOf(name, schema.fields),
    keys,
    composite: typeof key !== "string",
    fields: Object.keys(schema.fields),
    source: schema.fields
  }
  // `annotate` would store the identity on the last check, where a later check hides it.
  const ast = AST.annotate(AST.replaceChecks(schema.ast, undefined), { [identity]: info })
  const annotated = schema.rebuild(AST.replaceChecks(ast, schema.ast.checks))
  return Object.assign(annotated, { fields: schema.fields, [identity]: key }) as any
}

/**
 * Selects fields for a smaller response, retaining the key fields and record
 * identity. A full write only copies the selected fields into this result.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const pick = <S extends Entity, F extends keyof Fields<S> & string>(
  schema: S,
  ...fields: ReadonlyArray<F>
): Schema.Struct<Pick<Fields<S>, F | Keys<S[typeof identity]>>> & { readonly [identity]: S[typeof identity] } => {
  const info = selection(schema)
  const names = Array.from(new Set([...info.keys, ...fields]))
  const picked = Schema.Struct(Object.fromEntries(names.map((name) => [name, schema.fields[name]])))
  return Object.assign(picked.annotate({ [identity]: { ...info, fields: names } }), {
    [identity]: schema[identity]
  }) as any
}

/**
 * Targets requests containing the record for invalidation. With
 * `clearOnInvalidate: true`, this also clears matching idle results
 * from persistence, even after a reload.
 * Supply composite key values as a tuple in declaration order.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const record = <S extends Entity>(schema: S, id: Id<S>): Query.Target => ({
  _tag: "Record",
  key: keyOf(selection(schema), id)
})

/**
 * Applies pure field updaters to matching copies for a Command's `optimistic`
 * declaration. Each selection skips fields it does not include. Updaters
 * run again when another optimistic change settles.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const patch = <S extends Entity>(
  schema: S,
  id: Id<S>,
  fields: {
    readonly [F in Exclude<keyof Fields<S>, Keys<S[typeof identity]>>]?: (
      value: Fields<S>[F]["Type"]
    ) => Fields<S>[F]["Type"]
  }
): Query.Patch => ({ _tag: "RecordPatch", key: keyOf(selection(schema), id), fields })

/**
 * Writes a returned record to matching copies. A larger selection refetches
 * to confirm fields the response omitted. Declare `invalidates` separately for
 * requests whose membership or ordering could change.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const set = <S extends Entity>(schema: S, value: NoInfer<S["Type"]>): Query.Write => {
  const info = selection(schema)
  return { _tag: "RecordSet", key: keyOf(info, idOf(info, value)), fields: info.fields, value }
}
