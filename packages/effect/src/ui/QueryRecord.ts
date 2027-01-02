/**
 * Opts a query into sharing selected, typed records in its Query.Cache.
 * Keep definitions in the UI and reuse the exact schemas from the domain.
 * Give each tenant and permission scope its own cache and persistence prefix.
 *
 * @stability experimental
 * @since 4.2.4
 */
import type * as Effect from "../Effect.ts"
import type * as Option from "../Option.ts"
import type * as Schema from "../Schema.ts"
import * as Records from "./internal/queryRecords.ts"
import * as Query from "./Query.ts"

declare const contract: unique symbol
declare const patchType: unique symbol
type Entity = Records.Entity
type Key<F> = keyof F & string
type Keys<F> = Key<F> | readonly [Key<F>, ...Array<Key<F>>]
type Names<K> = K extends ReadonlyArray<infer N> ? N : K
type Identity<F, K> = K extends keyof F ? F[K] : { readonly [I in keyof K]: F[K[I] & keyof F] }

/**
 * Describes a shared identity and its decoded field contract. Only projected fields enter the cache.
 *
 * @stability experimental
 * @category models
 * @since 4.2.4
 */
export interface Definition<F, K extends Keys<F>, V extends Key<F> | undefined, Refs> extends Entity {
  readonly [patchType]: Changes<Definition<F, K, V, Refs>>
  readonly [contract]: { readonly fields: F; readonly key: K; readonly version: V; readonly refs: Refs }
}

type Any = Entity & {
  readonly [contract]: { readonly fields: any; readonly key: any; readonly version: any; readonly refs: any }
}
type Fields<R extends Any> = R[typeof contract]["fields"]
type Id<R extends Any> = Identity<Fields<R>, R[typeof contract]["key"]>
type RefsOf<R extends Any> = R[typeof contract]["refs"]
type Version<R extends Any> = R[typeof contract]["version"]
type Same<A, B> = [A, B] extends [B, A] ? true : false
type Target<A> = A extends null | undefined ? never : A extends ReadonlyArray<infer T> ? Target<T> :
A extends Option.Option<infer T> ? Target<T>
: A

/**
 * Defines a record family over an existing domain type. For composite keys, list the fields in tuple codec order.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const make = <F extends object>() =>
<
  const K extends Keys<F>,
  const V extends { [P in Key<F>]: F[P] extends string | number | bigint ? P : never }[Key<F>] | undefined = undefined,
  const Refs extends Partial<Record<Key<F>, Any>> = {}
>(name: string, options: {
  readonly id: K
  readonly idSchema: Schema.Top & { readonly Type: Identity<F, NoInfer<K>> }
  readonly revision?: V | undefined
  readonly refs?:
    | Refs
      & {
        [P in keyof Refs]: P extends keyof F ?
          Refs[P] extends Any ? Compatible<Target<F[P]>, Refs[P]> extends true ? Refs[P] : never : never :
          never
      }
    | undefined
}): Definition<F, K, V, Refs> => Records.entity(name, options) as Definition<F, K, V, Refs>

type Relation<P, F, R extends Any> = Same<Extract<P, null | undefined>, Extract<F, null | undefined>> extends true ?
  [NonNullable<F>] extends [ReadonlyArray<infer T>] ?
    [NonNullable<P>] extends [ReadonlyArray<infer U>] ? Relation<U, T, R> : false :
  [NonNullable<F>] extends [Option.Option<infer T>] ?
    [NonNullable<P>] extends [Option.Option<infer U>] ? Relation<U, T, R> : false :
  Compatible<NonNullable<P>, R> :
  false

type Compatible<P, R extends Any, F = Fields<R>> = [Names<R[typeof contract]["key"]>] extends [keyof P] ?
  false extends {
    [K in keyof P]-?: K extends keyof F ? K extends keyof RefsOf<R> ? Same<
          {} extends Pick<P, K> ? true : false,
          {} extends Pick<F, K> ? true : false
        > extends true ? Relation<P[K], F[K], RefsOf<R>[K]> : false :
      Same<Pick<P, K>, Pick<F, K>> :
      false
  }[keyof P] ? false :
  true :
  false

type Checked<R extends Any, P extends Schema.Top> =
  & P
  & (Compatible<NoInfer<P["Type"]>, NoInfer<R>> extends true ? unknown : never)
// A private member also prevents spreading a checked descriptor and replacing its schema.
declare class ProjectionCheck {
  private readonly checked: void
}

/**
 * A schema checked against its record definition by {@link project} for use in `sharing.projections`.
 *
 * @stability experimental
 * @category models
 * @since 4.2.4
 */
export type Projection = Records.Projection & ProjectionCheck

type Reuse<S> = Projection & Records.Root & { readonly _success: (s: S) => S }
type Policy<A, S> = {
  readonly projections?: ReadonlyArray<Projection> | undefined
  readonly refetchOn?: ReadonlyArray<Records.Rule<A>> | undefined
  readonly reuse?: [S] extends [never] ? never : ((args: A) => Reuse<S>) | undefined
}

/**
 * Selects projections, server-owned dependencies or a single-record lookup for a query.
 *
 * @stability experimental
 * @category configuration
 * @since 4.2.4
 */
export type Sharing<A, S = never> =
  & Policy<A, S>
  & (
    | { readonly projections: ReadonlyArray<Projection> }
    | { readonly refetchOn: ReadonlyArray<Records.Rule<A>> }
    | { readonly reuse: unknown }
  )

/**
 * Shares occurrences of this exact schema, including its declared child references.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const project = <R extends Any, P extends Schema.Top>(record: R, schema: Checked<R, P>): Projection => {
  const descriptor: Records.Projection = { record, schema }
  return descriptor as Projection
}

/**
 * Identifies the whole result of a single-record request. The mapping must identify the same resource and access scope as the fetcher.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const ref = <R extends Any, P extends Schema.Top>(
  record: R,
  schema: Checked<R, P>,
  id: NoInfer<Id<R>>
): Reuse<P["Type"]> => ({ record, schema, id }) as unknown as Reuse<P["Type"]>

type Link<R extends Any> = { readonly record: R; readonly id: Id<R> }
/**
 * References an existing record from a relation patch without providing new fields.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const link = <R extends Any>(record: R, id: NoInfer<Id<R>>): Link<R> => ({ record, id })

/**
 * Removes an optional own property. This differs from setting its value to `undefined`.
 *
 * @stability experimental
 * @category constants
 * @since 4.2.4
 */
export const absent: typeof Records.absent = Records.absent

type Linked<A, R extends Any> = A extends null | undefined ? A :
  A extends ReadonlyArray<infer T> ? ReadonlyArray<Linked<T, R>> :
  A extends Option.Option<infer T> ? Option.Option<Linked<T, R>>
  : Link<R>
type Value<R extends Any, K extends keyof Fields<R>> = K extends keyof RefsOf<R> ? Linked<Fields<R>[K], RefsOf<R>[K]>
  : Fields<R>[K]
type Changes<R extends Any> = {
  readonly [K in keyof Fields<R>]?: K extends Names<R[typeof contract]["key"]> | Version<R> ? never :
    | Value<R, K>
    | ((previous: Value<R, K>) => Value<R, K>)
    | ({} extends Pick<Fields<R>, K> ? typeof absent : never)
}

/**
 * Predicts changes to known fields for the lifetime of a Command. Transforms must be pure because outstanding predictions replay in issue order.
 *
 * **Gotchas**
 *
 * Throws a `TypeError` if the changes include an identity field or the revision field.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const patch = <R extends Any, P extends Readonly<Record<string, unknown>>>(
  record: R & { readonly [patchType]: P },
  id: NoInfer<Id<R>>,
  changes: NoInfer<P>
): Records.Patch => {
  const fields = { ...changes }
  for (const key of Object.keys(fields)) {
    if (record.keys.includes(key) || key === record.revision) {
      throw new TypeError(`Cannot patch ${record.name}.${key}`)
    }
  }
  const descriptor: Records.PatchData = {
    _tag: "RecordPatch",
    record,
    id,
    changes: fields
  }
  return descriptor as Records.Patch
}

/**
 * Hides a record at every placement until the Command settles. A successful void Command confirms the deletion.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const remove = <R extends Any>(record: R, id: NoInfer<Id<R>>): Records.Patch => {
  const descriptor: Records.PatchData = {
    _tag: "RecordPatch",
    record,
    id,
    changes: undefined
  }
  return descriptor as Records.Patch
}

/**
 * Confirms a projection returned by a Command. Supply `unchangedSince` only when the server guarantees all omitted fields have stayed unchanged since that revision.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const set = <R extends Any, P extends Schema.Top>(
  record: R,
  schema: Checked<R, P>,
  value: NoInfer<P["Type"]>,
  options?: {
    readonly unchangedSince: Version<R> extends keyof Fields<R> ? NoInfer<Fields<R>[Version<R>]> : never
  }
): Records.Write => {
  const descriptor: Records.WriteData = {
    _tag: "RecordWrite",
    record,
    schema,
    value,
    kind: "set",
    base: options?.unchangedSince
  }
  return descriptor as Records.Write
}

/**
 * Confirms creation, allowing a previously deleted identity to be used again.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const created = <R extends Any, P extends Schema.Top>(
  record: R,
  schema: Checked<R, P>,
  value: NoInfer<P["Type"]>
): Records.Write => {
  const descriptor: Records.WriteData = { _tag: "RecordWrite", record, schema, value, kind: "created" }
  return descriptor as Records.Write
}

/**
 * Confirms deletion of an identity in a Command's writes.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const removed = <R extends Any>(record: R, id: NoInfer<Id<R>>): Records.Write => {
  const descriptor: Records.WriteData = {
    _tag: "RecordWrite",
    record,
    id,
    kind: "removed"
  }
  return descriptor as Records.Write
}

/**
 * Subscribes a server-owned result to confirmed field changes. Query scope covers potential entrants and empty results. Member scope only covers referenced records.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const onChanged = <R extends Any, K extends Key<Fields<R>>, A = unknown>(
  record: R,
  fields: readonly [K, ...Array<K>],
  options: {
    readonly scope: "query" | "members"
    readonly when?:
      | ((before: Pick<Fields<R>, K> | undefined, after: Pick<Fields<R>, K> | undefined, args: A) => boolean)
      | undefined
  }
): Records.Rule<A> => ({ record, fields, ...options, event: "change" })

/**
 * Refetches a server-owned result when a Command confirms creation.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const onCreated = (record: Entity): Records.Rule<unknown> => ({ record, scope: "query", event: "created" })

/**
 * Refetches a server-owned result when a Command confirms deletion.
 *
 * @stability experimental
 * @category constructors
 * @since 4.2.4
 */
export const onRemoved = (record: Entity): Records.Rule<unknown> => ({ record, scope: "query", event: "removed" })

/**
 * Reads a complete masked projection from the current cache without fetching. The value can be stale.
 *
 * @stability experimental
 * @category accessors
 * @since 4.2.4
 */
export const peek = <R extends Any, P extends Schema.Top>(
  record: R,
  schema: Checked<R, P>,
  id: NoInfer<Id<R>>
): Effect.Effect<Option.Option<P["Type"]>, never, Query.Cache> =>
  Query.Cache.useSync((cache) => Query.internals(cache).records(record).peek(record, schema, id))

/**
 * Offers a non-authoritative observation. An observation without comparable revision evidence cannot supersede a confirmed write.
 *
 * @stability experimental
 * @category combinators
 * @since 4.2.4
 */
export const observe = <R extends Any, P extends Schema.Top>(
  record: R,
  schema: Checked<R, P>,
  value: NoInfer<P["Type"]>
): Effect.Effect<void, never, Query.Cache> =>
  Query.Cache.useSync((cache) => Query.internals(cache).records(record).observe(record, schema, value))
