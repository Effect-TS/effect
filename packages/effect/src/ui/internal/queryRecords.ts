/** @internal */
import * as Equal from "../../Equal.ts"
import * as Hash from "../../Hash.ts"
import * as Option from "../../Option.ts"
import * as AsyncResult from "../../reactivity/AsyncResult.ts"
import * as Schema from "../../Schema.ts"
import type * as Query from "../Query.ts"
import { canonical, sequence } from "./queryCore.ts"
import { absent, compile, deleted, missing, object, unavailable, type Visit, type Walk } from "./recordPlan.ts"

export { absent }
type Entry = Query.Entry
type Revision = number | string | bigint
const maxFences = 1024

// A blocked Bloom filter for compacted deletions. The low ten bits pick
// the bucket. Three slices of the remaining hash set bits within it. A
// negative match is definitive, a positive match requires generation proof.
const deletionBits = (hash: number) =>
  (BigInt("1") << BigInt((hash >>> 10) & 1023)) |
  (BigInt("1") << BigInt((hash >>> 15) & 1023)) |
  (BigInt("1") << BigInt((hash >>> 20) & 1023))

export interface Entity {
  readonly name: string
  readonly keys: ReadonlyArray<string>
  readonly refs: Readonly<Record<string, Entity>>
  readonly revision?: string | undefined
  readonly identity: (input: any) => unknown
  readonly key: (id: unknown) => string
  /** @internal */
  readonly store: typeof makeStore
}

export const entity = (name: string, options: {
  readonly id: string | ReadonlyArray<string>
  readonly idSchema: Schema.Top
  readonly refs?: Readonly<Record<string, Entity>> | undefined
  readonly revision?: string | undefined
}): Entity => {
  const id = options.id
  const encode = Schema.encodeSync(Schema.toCodecJson(options.idSchema as Schema.Codec<unknown, unknown>))
  return {
    name,
    keys: typeof id === "string" ? [id] : id,
    refs: options.refs ?? {},
    revision: options.revision,
    identity: typeof id === "string" ? (input) => input[id] : (input) => id.map((k) => input[k]),
    key: (id) => canonical(encode(id)),
    store: makeStore
  }
}

export interface Projection {
  readonly record: Entity
  readonly schema: Schema.Top
}
export interface Root extends Projection {
  readonly id: unknown
}
export interface Rule<A> {
  readonly record: Entity
  readonly event: "change" | "created" | "removed"
  readonly fields?: ReadonlyArray<string>
  readonly scope: "members" | "query"
  readonly when?: ((before: any, after: any, args: A) => boolean) | undefined
}
export interface Policy {
  readonly projections?: ReadonlyArray<Projection> | undefined
  readonly refetchOn?: ReadonlyArray<Rule<any>> | undefined
  readonly reuse?: ((args: any) => Root) | undefined
}
// Object spreads lose private members, so replacing a checked payload
// requires going back through a typed QueryRecord constructor.
declare class CommandCheck {
  private readonly checked: void
}
export type Patch = PatchData & CommandCheck
export type Write = WriteData & CommandCheck
export interface PatchData {
  readonly _tag: "RecordPatch"
  readonly record: Entity
  readonly id: unknown
  readonly changes: Readonly<Record<string, any>> | undefined
}
export type WriteData =
  & { readonly _tag: "RecordWrite"; readonly record: Entity }
  & (
    | { readonly kind: "removed"; readonly id: unknown }
    | {
      readonly kind: "set" | "created"
      readonly schema: Schema.Top
      readonly value: unknown
      readonly base?: unknown
    }
  )

interface Fact {
  readonly value: any
  readonly at: number
  readonly expires: number
  readonly observedFloor: Revision | undefined
  revision: Revision | undefined
  readonly start: number
  readonly commit: number
  // Read evidence can change without superseding the last issued write.
  readonly writeStart: number
  readonly sources: WeakSet<object> | undefined
}
interface Row {
  readonly record: Entity
  readonly key: string
  readonly facts: Map<string, Fact>
  readonly members: Set<Binding>
  readonly pending: Map<number, Array<Patch>>
  readonly parked: Map<string, Offer>
  // Inputs first learned while a prediction depends on them.
  provisional?: Set<string> | undefined
  // Void successes have a settlement position even without a known value.
  unresolved?: Map<string, number> | undefined
  pins: number
  floor?: Revision | undefined
  barrier: number
  removed: boolean
}
interface Family {
  readonly record: Entity
  readonly rows: Map<string, Row>
  // A declared root is known before the first response. Index it independently
  // of rendered dependencies so cold requests neither pin nor acquire facts.
  readonly roots: Map<string, Set<Entry>>
  // Local drafts depend on deletion and recreation without owning any facts
  // or subscribing to field changes and membership rules.
  readonly drafts: Map<string, Set<Binding>>
  readonly fences: Map<string, Pick<Row, "barrier" | "removed" | "floor" | "unresolved">>
  readonly deletions: Map<number, { bits: bigint; floor: Revision | undefined }>
  compactedAt: number
  readonly policies: Map<string, boolean>
  readonly rules: Map<string, Set<Binding>>
}
interface Binding {
  readonly entry: Entry
  readonly walk: Walk
  readonly root: Root | undefined
  readonly deps: Map<Row, Set<string>>
  draftKeys?: Map<Family, Set<string>> | undefined
  readonly rules: Array<Set<Binding>>
  token: object
  skeleton: any
  optimistic: any
  stale: boolean
  authorizedAt: number
  suspendedBy?: number | undefined
}
interface Offer {
  readonly row: Row
  readonly values: Map<string, any>
  readonly children?: Map<string, Array<Row>> | undefined
  readonly start: number
  readonly at: number
  readonly expires: number
  readonly source?: Binding | undefined
  readonly write?: boolean
  readonly creation?: boolean
  readonly base?: unknown
  readonly promotion?: boolean
  readonly observation?: boolean
}

interface Host {
  readonly denied: Set<string>
  readonly settleOnce: boolean
  readonly now: () => number
  readonly emit: (entry: Entry) => void
  readonly invalidate: (entry: Entry) => void
  readonly ttl: (entry: Entry, result: AsyncResult.Success<any, any>) => number
  readonly report: (problem: Query.Problem.Any) => void
  readonly fence: () => void
  readonly save: (entry: Entry, result: AsyncResult.Success<any, any>) => void
}

const trace = (entry: Entry, source: number, action: string, fields: ReadonlyArray<string>) => {
  if (action === "refetch") entry.recordCause = source
  entry.trace = { source, action, fields }
}

const rootKey = (root: Root) => root.record.key(root.id)
const mismatched = (root: Root | undefined, value: any) =>
  root !== undefined && root.record.key(root.record.identity(value)) !== rootKey(root)

const ruleKeys = (rule: Rule<any>) => rule.fields?.map((field) => "." + field) ?? [rule.event]
const index = <K, V>(map: Map<K, Set<V>>, key: K): Set<V> => {
  let values = map.get(key)
  if (!values) map.set(key, values = new Set())
  return values
}

const releaseDraft = (binding: Binding) => {
  if (!binding.draftKeys) return
  for (const [group, keys] of binding.draftKeys) {
    for (const key of keys) {
      const readers = group.drafts.get(key)!
      readers.delete(binding)
      if (!readers.size) group.drafts.delete(key)
    }
  }
  binding.draftKeys = undefined
}

const release = (binding: Binding) => {
  releaseDraft(binding)
  for (const row of binding.deps.keys()) row.members.delete(binding)
  binding.deps.clear()
}

const readersOf = (row: Row, key: string) =>
  Array.from(row.members).filter((binding) => binding.deps.get(row)!.has(key))

// A versionless response can certify its own request only until a newer
// revision arrives. A different request must prove every mutable field.
const compatible = (row: Row, key: string, fact: Fact, binding: Binding | undefined): boolean =>
  !row.unresolved?.has(key) && (row.record.revision === undefined ||
    (fact.revision !== undefined ?
      fact.revision === row.floor :
      binding !== undefined && fact.sources?.has(binding.token) === true && fact.observedFloor === row.floor))

const previousSuccess = (entry: Entry) =>
  entry.result?._tag === "Failure" ? Option.getOrUndefined(entry.result.previousSuccess) : entry.result

const changeResult = (entry: Entry, value: any) => {
  const previous = previousSuccess(entry)
  const next = unavailable(value)
    ? undefined
    : AsyncResult.success(value, { timestamp: previous?.timestamp ?? entry.settledAt })
  entry.result = entry.result?._tag === "Failure"
    ? AsyncResult.failure(entry.result.cause, { previousSuccess: Option.fromUndefinedOr(next) })
    : next
}

const readFields = (facts: Map<string, Fact>, fields: ReadonlyArray<string>) => {
  const out: Record<string, unknown> = {}
  for (const key of fields) {
    const fact = facts.get(key)
    if (!fact) return undefined
    if (fact.value !== absent) out[key] = fact.value
  }
  return out
}

const pendingField = (row: Row, key: string) => {
  for (const patches of row.pending.values()) {
    for (const patch of patches) {
      if (!patch.changes || Object.hasOwn(patch.changes, key)) return true
    }
  }
  return false
}

const revisionOf = ({ row, values }: Offer): Revision | undefined =>
  row.record.revision ? values.get(row.record.revision) : undefined

// Check ordering before displacing either a confirmed fact or a waiting read.
// Elements of one stream are ordered, but keep its original start against writes.
const ordered = (
  { observation, promotion, source, start, write }: Offer,
  old: Fact | undefined,
  rev: Revision | undefined,
  newer: boolean,
  settled: number | undefined
) => {
  // A void success has no comparable revision. An observation has no
  // trustworthy start, and an overlapping read or write can predate it.
  if (settled !== undefined && (observation || start < settled && !promotion)) return false
  if (!old) return true
  // A partial response can advance the floor ahead of this field. Conversely,
  // a pending sibling can hold the floor behind an already observed field.
  if (rev !== undefined && old.revision !== undefined) {
    if (rev !== old.revision) return rev > old.revision
  } else if (newer && !old.writeStart) return true
  // A higher record floor cannot order a response against an unversioned
  // write to this field. Fall back to issue and settlement positions.
  if (write) return old.writeStart <= start
  if (observation && old.writeStart > 0) return false
  return old.commit <= start || (source?.entry.live && old.start === start)
}

/** @internal */
export type Store = ReturnType<typeof makeStore>

const makeStore = (host: Host) => {
  const families = new Map<string, Family>()
  const bindings = new Map<Entry, Binding>()
  const plans = new WeakMap<Entry["def"], { readonly walk: Walk; readonly root: Projection | undefined }>()
  const projections = new WeakMap<Schema.Top, Map<Entity, Walk>>()
  const evictedAuthorizations = new Map<string, number>()
  const requestKey = (def: Entry["def"], argsKey: string) => JSON.stringify(def.name) + argsKey
  const problem = (message: string) => host.report({ _tag: "InvalidSharing", message: "[QueryRecord] " + message })
  const family = (record: Entity) => {
    let found = families.get(record.name)
    if (found && found.record !== record) throw new Error("duplicate record name " + record.name)
    if (!found) {
      families.set(
        record.name,
        found = {
          record,
          rows: new Map(),
          roots: new Map(),
          drafts: new Map(),
          fences: new Map(),
          deletions: new Map(),
          compactedAt: 0,
          rules: new Map(),
          policies: new Map()
        }
      )
    }
    return found
  }
  const register = (record: Entity) => family(record).policies
  const projection = (record: Entity, schema: Schema.Top) => {
    let byRecord = projections.get(schema)
    if (!byRecord) projections.set(schema, byRecord = new Map())
    let walk = byRecord.get(record)
    if (!walk) byRecord.set(record, walk = compile(schema, [{ record, schema }], register))
    return walk
  }
  // A sequence floor alone cannot reject a new read of a deleted revision.
  // Fold evicted tombstones into bounded buckets. A collision requires proof
  // above both revisions, or explicit creation if either revision was unknown.
  const compact = (group: Family) => {
    group.compactedAt = ++sequence.last
    for (const [key, mark] of group.fences) {
      if (!mark.removed) continue
      const hash = Hash.string(key)
      const slot = hash & (maxFences - 1)
      const old = group.deletions.get(slot)
      const bits = deletionBits(hash)
      if (!old) group.deletions.set(slot, { bits, floor: mark.floor })
      else {
        old.bits |= bits
        if (mark.floor === undefined || old.floor !== undefined && mark.floor > old.floor) old.floor = mark.floor
      }
    }
    group.fences.clear()
  }
  const history = (group: Family, key: string) => {
    const exact = group.fences.get(key)
    if (exact || !group.deletions.size) return exact
    const hash = Hash.string(key)
    const bucket = group.deletions.get(hash & (maxFences - 1))
    if (!bucket) return
    const bits = deletionBits(hash)
    if ((bucket.bits & bits) === bits) {
      return { removed: true, barrier: group.compactedAt, floor: bucket.floor }
    }
  }
  // A link names the target as of issue, even if the transform first runs
  // during replay or promotion. Keep links copied from the input unchanged.
  const stampLinks = (value: any, start: number): any => {
    if (value == null || value === absent) return value
    if (Array.isArray(value)) return value.map((item) => stampLinks(item, start))
    if (Option.isOption(value)) return Option.map(value, (item) => stampLinks(item, start))
    if (value.generation !== undefined) return value
    const { record, id } = value
    const group = family(record)
    const key = record.key(id)
    const mark = group.rows.get(key) ?? history(group, key)
    return { record, id, generation: Math.min(start, mark?.barrier ?? group.compactedAt) }
  }
  const predict = (patch: Patch, key: string, current: any, start: number) => {
    if (!patch.changes) return deleted
    if (!Object.hasOwn(patch.changes, key)) return current
    const change = patch.changes[key]
    const next = typeof change === "function" ? change(current === absent ? undefined : current) : change
    return next !== current && Object.hasOwn(patch.record.refs, key) ? stampLinks(next, start) : next
  }
  const lookup = (record: Entity, id: unknown): Row => {
    const group = family(record)
    const rows = group.rows
    const key = record.key(id)
    let row = rows.get(key)
    if (!row) {
      rows.set(
        key,
        row = {
          record,
          key,
          facts: new Map(),
          members: new Set(),
          pending: new Map(),
          parked: new Map(),
          pins: 0,
          barrier: group.compactedAt,
          removed: false,
          ...history(group, key)
        }
      )
      group.fences.delete(key)
    }
    return row
  }
  const collect = (row: Row) => {
    if (row.members.size || row.pending.size || row.pins || family(row.record).rows.get(row.key) !== row) return
    // Keep only the ordering floor after eviction. An overlapping read can
    // outlive the last request holding these facts.
    const group = family(row.record)
    let barrier = row.barrier
    for (const fact of row.facts.values()) {
      if (fact.writeStart || fact.revision === undefined) barrier = Math.max(barrier, fact.commit)
    }
    if (barrier > group.compactedAt || row.floor !== undefined || row.removed || row.unresolved?.size) {
      if (group.fences.size >= maxFences) compact(group)
      group.fences.set(row.key, { floor: row.floor, removed: row.removed, barrier, unresolved: row.unresolved })
    }
    group.rows.delete(row.key)
    row.facts.clear()
  }
  const clear = (entry: Entry, revoke = false) => {
    const binding = bindings.get(entry)
    if (!binding) return
    if (revoke) {
      binding.authorizedAt = 0
      host.denied.add(requestKey(entry.def, entry.argsKey))
      host.fence()
    }
    const rows = Array.from(binding.deps.keys())
    release(binding)
    rows.forEach(collect)
    binding.skeleton = missing
    binding.optimistic = undefined
  }
  const releaseSuspension = (binding: Binding) => {
    if (binding.suspendedBy === undefined) return
    pending.get(binding.suspendedBy)?.entries.delete(binding.entry)
    binding.suspendedBy = undefined
  }
  const drop = (entry: Entry) => {
    const binding = bindings.get(entry)
    if (!binding) return
    persist(binding)
    releaseSuspension(binding)
    clear(entry)
    const { root } = binding
    if (root) {
      const { roots } = family(root.record)
      const key = rootKey(root)
      const entries = roots.get(key)
      if (entries?.delete(entry) && !entries.size) roots.delete(key)
    }
    if (binding.authorizedAt) {
      // A late denial may outlive the successful entry. Losing proof here
      // must err on the side of honoring the denial.
      if (evictedAuthorizations.size >= maxFences) evictedAuthorizations.clear()
      evictedAuthorizations.set(requestKey(entry.def, entry.argsKey), binding.authorizedAt)
    }
    for (const set of binding.rules) set.delete(binding)
    bindings.delete(entry)
  }

  // Recompose using per-field evidence, including each outgoing edge. A missing
  // fact is never interpreted as an optional key, an empty container or a null.
  const render = (
    binding: Binding | undefined,
    walk: Walk,
    skeleton: any,
    optimistic = false,
    previous?: any,
    alternate?: any
  ) => {
    let expires = Infinity
    let oldest = Infinity
    let patched = false
    const visit: Visit = (shape, link, prior, base) => {
      const record = shape.record!
      if (link.record !== record) return missing
      // Revisiting a deleted list position must not recreate an unowned row.
      const group = family(record)
      const key = record.key(link.id)
      const current = group.rows.get(key)
      const mark = current ?? history(group, key)
      if (mark?.removed || link.generation !== undefined && (mark?.barrier ?? group.compactedAt) > link.generation) {
        return deleted
      }
      if (!current && !binding) return missing
      const row = current ?? lookup(record, link.id)
      let deps = binding?.deps.get(row)
      if (binding && !deps) {
        binding.deps.set(row, deps = new Set())
        row.members.add(binding)
      }
      // A plain literal keeps V8's fast properties, unlike a null prototype.
      const out: Record<string, unknown> = {}
      for (const field of shape.fields) {
        const key = field.key
        deps?.add(key)
        const fact = row.facts.get(key)
        if (!fact) return missing
        oldest = Math.min(oldest, fact.at)
        expires = Math.min(expires, fact.expires)
        if (!record.keys.includes(key) && !compatible(row, key, fact, binding)) expires = -Infinity
        let value = fact.value
        if (optimistic) {
          for (const [start, patches] of row.pending) {
            for (const patch of patches) {
              const next = predict(patch, key, value, start)
              if (next !== value) patched = true
              if (next === deleted) return deleted
              value = next
            }
          }
        }
        if (value === absent && field.optional) continue
        const next = field.walk(value, visit, prior?.[key], base?.[key])
        if (next === deleted && field.optional) continue
        if (next === missing || next === deleted) return next
        out[key] = next
      }
      return shape.make(out, prior, base)
    }
    const value = skeleton === missing ? missing : walk(skeleton, visit, previous, alternate)
    return { value, expires, oldest, patched }
  }

  const rebuild = (binding: Binding, supplied = false, issuing = false) => {
    const { entry, walk, skeleton } = binding
    const prior = previousSuccess(entry)?.value
    // Issuing adds pending layers and no facts, so the server view still holds.
    const held = issuing && binding.optimistic === undefined && prior !== undefined
    const old = held ? [] : Array.from(binding.deps.keys())
    if (!held) release(binding)
    // Each view can reuse matching branches from the other. This keeps a
    // prediction stable on confirmation and unrelated rows stable on rollback.
    const previous = binding.optimistic
    const result = held
      ? { value: prior, expires: 0, oldest: 0 }
      : render(binding, walk, skeleton, false, supplied ? undefined : prior, previous)
    if (prior !== result.value) changeResult(entry, result.value)
    binding.optimistic = undefined
    if (Array.from(binding.deps.keys()).some((row) => row.pending.size)) {
      try {
        const predicted = render(binding, walk, skeleton, true, previous, result.value)
        if (predicted.patched) binding.optimistic = predicted.value
      } catch {
        problem(entry.def.name + " rejected a record patch")
      }
    }
    old.forEach(collect)
    return result
  }

  const reuse = (binding: Binding) => {
    const { root, entry } = binding
    if (
      !root || entry.obsolete || entry.invalidated || entry.cleared ||
      host.denied.has(requestKey(entry.def, entry.argsKey)) ||
      entry.fetch
    ) {
      return
    }
    const row = lookup(root.record, root.id)
    if (!row.facts.size || row.removed) {
      trace(entry, ++sequence.last, "miss", [])
      collect(row)
      return
    }
    binding.skeleton = root
    const evidence = rebuild(binding)
    if (!entry.result || entry.result._tag !== "Success") {
      trace(entry, ++sequence.last, "incomplete", [])
      return
    }
    // A server cache will never revalidate a settled result. Do not install a
    // mixed revision there, even as a stale value for display.
    if (host.settleOnce && evidence.expires === -Infinity) {
      trace(entry, ++sequence.last, "stale", [])
      clear(entry)
      entry.result = undefined
      return
    }
    const at = Math.min(evidence.oldest, host.now())
    entry.settledAt = at
    entry.staleMs = Math.min(host.ttl(entry, entry.result), evidence.expires - at)
    trace(entry, ++sequence.last, entry.staleMs > host.now() - at ? "reuse" : "stale", [])
  }

  const planFor = (def: Entry["def"], root: Root | undefined) => {
    const policy = def.sharing!
    const list = policy.projections ?? []
    let plan = plans.get(def)
    if (!plan) {
      plan = { walk: compile(def.success, root ? [...list, root] : list, register), root }
      plans.set(def, plan)
    } else if (plan.root?.schema !== root?.schema || plan.root?.record !== root?.record) {
      throw new Error("reuse must identify the same projection for every argument")
    }
    return plan.walk
  }

  const bind = (entry: Entry) => {
    const { def } = entry
    const policy = def.sharing!
    const root = policy.reuse?.(entry.args)
    try {
      const walk = planFor(def, root)
      const key = requestKey(def, entry.argsKey)
      const binding: Binding = {
        entry,
        walk,
        root,
        deps: new Map(),
        rules: [],
        token: {},
        skeleton: missing,
        optimistic: undefined,
        stale: false,
        authorizedAt: evictedAuthorizations.get(key) ?? 0
      }
      evictedAuthorizations.delete(key)
      bindings.set(entry, binding)
      if (root) index(family(root.record).roots, rootKey(root)).add(entry)
      for (const rule of policy.refetchOn ?? []) {
        const group = family(rule.record)
        if (rule.scope === "members") continue
        for (const key of ruleKeys(rule)) {
          const set = index(group.rules, key)
          set.add(binding)
          binding.rules.push(set)
        }
      }
      // Keep the invalidation sequence for older snapshots and Command results.
      // A successful fetch started after it satisfies this request across eviction.
      if (!entry.result && entry.touched <= binding.authorizedAt) reuse(binding)
    } catch (error) {
      drop(entry)
      problem(def.name + " " + (error instanceof Error ? error.message : "invalid projection"))
      throw error
    }
  }

  // All fields are admitted before publishing any watcher callback. Only changed
  // field indexes and matching subscriptions contribute work to this commit.
  const transaction = (source: number, action: string, supplier?: Binding) => {
    const dirty = new Set<Binding>()
    let drafts: Set<Binding> | undefined
    const observed = new Set<Row>()
    const supplied = new Set<Binding>()
    const affected = new Map<Row, { before: Map<string, Fact>; fields: Set<string>; event: Rule<any>["event"] }>()
    const retry = new Set<Entry>()
    const changed = new Set<string>()
    const touch = (row: Row, key?: string) => {
      for (const binding of key === undefined ? row.members : readersOf(row, key)) dirty.add(binding)
      if (key !== undefined) changed.add(key)
      else {
        for (const binding of family(row.record).drafts.get(row.key) ?? []) (drafts ??= new Set()).add(binding)
      }
    }
    const remember = (row: Row, event: Rule<any>["event"] = "change") => {
      let change = affected.get(row)
      if (!change) affected.set(row, change = { before: new Map(row.facts), fields: new Set(), event })
      if (event !== "change") change.event = event
      return change
    }
    // Parked links own their children until the replacement or rollback
    // has been rendered and the new reader dependencies are installed.
    let released: Array<Row> | undefined
    const unpark = (row: Row, key: string, offer: Offer) => {
      row.parked.delete(key)
      for (const child of offer.children?.get(key) ?? []) (released ??= []).push(child)
    }
    const remove = (row: Row) => {
      if (row.barrier > source || row.removed) {
        observed.add(row)
        return
      }
      remember(row, "removed")
      for (const entry of family(row.record).roots.get(row.key) ?? []) {
        if (entry.watchers.size) retry.add(entry)
      }
      touch(row)
      row.removed = true
      row.barrier = ++sequence.last
      row.facts.clear()
      row.provisional = undefined
      row.unresolved = undefined
      row.pending.clear()
      // A revision withheld from readers still belongs to this generation.
      for (const [key, offer] of row.parked) {
        const rev = revisionOf(offer)
        if (rev !== undefined && (row.floor === undefined || rev > row.floor)) row.floor = rev
        unpark(row, key, offer)
      }
    }
    const stale = (offer: Offer) => {
      if (offer.source) {
        offer.source.stale = true
        if (offer.source.entry.live && offer.source !== supplier) retry.add(offer.source.entry)
      }
    }
    const accept = (offer: Offer) => {
      const { row, values, start, write, creation, promotion } = offer
      const { record, facts } = row
      const rev = revisionOf(offer)
      const floor = row.floor
      if (start < row.barrier || row.removed && !creation) {
        stale(offer)
        return
      }
      if (creation && (write || row.removed)) {
        remember(row, "created")
        row.removed = false
        row.floor = undefined
        // An explicit creation advances the generation. A qualifying read
        // already has links stamped with the deletion barrier.
        if (write) row.barrier = ++sequence.last
        facts.clear()
        row.provisional = undefined
        row.unresolved = undefined
        touch(row)
      } else if (rev !== undefined && floor !== undefined && rev < floor) {
        for (const [key, value] of values) if (!Equal.equals(value, facts.get(key)?.value)) stale(offer)
        return
      }
      const newer = rev !== undefined && (row.floor === undefined || rev > row.floor)
      const held = new Set<string>()
      if (!write && row.pending.size) {
        // Quarantine the revision together with all pending fields it
        // certifies, including values that match the pre-Command base.
        let defer = false
        for (const [key, value] of values) {
          if (!pendingField(row, key) || record.keys.includes(key)) continue
          const old = facts.get(key)
          // The first known input is the base for the prediction itself.
          if (!old || !ordered(offer, old, rev, newer, row.unresolved?.get(key))) continue
          if (row.parked.has(key) || !Equal.equals(old.value, value)) defer = true
          held.add(key)
        }
        if (!defer) held.clear()
        if (held.size) {
          for (const key of held) {
            const prior = row.parked.get(key)
            if (prior) {
              const previous = revisionOf(prior)
              if (rev !== undefined && rev === previous && !Equal.equals(prior.values.get(key), values.get(key))) {
                problem(record.name + " has conflicting data at the same revision")
              }
              if (previous !== undefined && (rev === undefined || rev <= previous)) continue
              if (rev === undefined && start < prior.start) continue
              unpark(row, key, prior)
            }
            for (const child of offer.children?.get(key) ?? []) child.pins++
            row.parked.set(key, offer)
          }
          if (record.revision && rev !== undefined) held.add(record.revision)
          stale(offer)
        }
      }
      if (newer && !held.size) {
        row.floor = rev
        if (offer.base !== undefined && offer.base === floor) {
          for (const [key, fact] of facts) {
            if (!values.has(key) && fact.revision === floor) {
              fact.revision = rev
              row.provisional?.delete(key)
            }
          }
        }
      }
      for (const [key, value] of values) {
        const old = facts.get(key)
        const same = old && Equal.equals(old.value, value)
        if (held.has(key) && old) continue
        const identity = record.keys.includes(key)
        // Observations carry no request TTL. Mere corroboration must not
        // replace the evidence (or source token) of a reusable field.
        if (offer.observation && same && (identity || rev === old.revision)) continue
        // Keys are revision-independent, but a late read must still respect
        // the observation time and deadline of the winning response.
        if (identity && old && !write && old.commit > start) continue
        let sources: WeakSet<object> | undefined
        if (!identity) {
          const settled = row.unresolved?.get(key)
          const equalRevision = rev !== undefined && rev === old?.revision
          if (!same && equalRevision && settled === undefined) {
            problem(record.name + " has conflicting data at the same revision")
            stale(offer)
            continue
          }
          const admit = ordered(offer, old, rev, newer, settled)
          // Equal versionless reads can each certify their own request. An
          // overlapping read only adds its token to the winning evidence.
          if (record.revision && rev === undefined && offer.source) {
            if (same && settled === undefined && old.observedFloor === row.floor) sources = old.sources
            if (admit) sources ??= new WeakSet()
            if (admit || !write) sources?.add(offer.source.token)
          }
          if (!admit) {
            if (!same) {
              stale(offer)
              // An in-flight first read had no dependency to invalidate at
              // settlement. A mounted reader needs a new, ordered request.
              const entry = offer.source?.entry
              if (entry && (entry.live || settled !== undefined && entry.watchers.size)) retry.add(entry)
            }
            continue
          }
          if (write && !promotion) row.provisional?.delete(key)
          else if (!old && row.pending.size && pendingField(row, key)) (row.provisional ??= new Set()).add(key)
        }
        if (same && !promotion && !row.unresolved?.has(key)) {
          // Keep a stronger revision, including one waiting on another field.
          // An equal record confirmation at the same floor also keeps all
          // request tokens and deadlines. Only the write position advances.
          const stronger = !identity && rev === undefined && old.revision !== undefined &&
            (row.floor === undefined || old.revision >= row.floor)
          const confirmation = write && !offer.source && old.observedFloor === row.floor &&
            (identity || rev === old.revision)
          if (stronger || confirmation) {
            if (write) facts.set(key, { ...old, start, commit: ++sequence.last, writeStart: start })
            continue
          }
        }
        if (!same && !identity && (old || write)) {
          remember(row).fields.add(key)
          touch(row, key)
        } else if (!old) touch(row, key)
        const commit = ++sequence.last
        if (promotion) (row.unresolved ??= new Map()).set(key, commit)
        else row.unresolved?.delete(key)
        facts.set(key, {
          value: same ? old.value : value,
          observedFloor: row.floor,
          revision: rev,
          at: offer.at,
          expires: offer.expires,
          start,
          commit,
          writeStart: Math.max(old?.writeStart ?? 0, write ? start : 0),
          sources
        })
      }
    }

    const split = (walk: Walk, input: any, meta: Omit<Offer, "row" | "values">, covered?: Set<Row>) => {
      const offers: Array<Offer> = []
      let creatingRoot = meta.creation === true
      const visit: Visit = (shape, value) => {
        const record = shape.record!
        const id = record.identity(value)
        const row = lookup(record, id)
        observed.add(row)
        // A post-delete read must prove a newer version. Unversioned
        // sources rely on the same read-after-write guarantee as updates.
        const creation = creatingRoot || (row.removed && meta.source !== undefined && !meta.write &&
          meta.start > row.barrier && (record.revision === undefined ||
            row.floor !== undefined && shape.fields.some((f) => f.key === record.revision) &&
              value[record.revision] > row.floor))
        creatingRoot = false
        if (row.barrier > meta.start || row.removed && !creation) {
          if (meta.source) meta.source.stale = true
          return deleted
        }
        const values = new Map<string, any>()
        let children: Map<string, Array<Row>> | undefined
        for (const field of shape.fields) {
          if (!Object.hasOwn(value, field.key)) {
            if (!field.optional) return missing
            values.set(field.key, absent)
            continue
          }
          const offset = offers.length
          const next = field.walk(value[field.key], visit)
          if (next === missing || next === deleted && !field.optional) return next
          if (row.pending.size && offset < offers.length) {
            ;(children ??= new Map()).set(field.key, offers.slice(offset).map((o) => o.row))
          }
          values.set(field.key, next === deleted ? absent : next)
        }
        offers.push({ ...meta, row, values, children, creation })
        return { record, id, generation: row.barrier }
      }
      visit.splitting = true
      const skeleton = walk(input, visit)
      if (skeleton !== missing && skeleton !== deleted) {
        for (const offer of offers) {
          covered?.add(offer.row)
          accept(offer)
        }
      }
      return skeleton
    }

    const flush = (coordinated = false, deferred?: Set<Entry>) => {
      for (const [row, { before, event, fields }] of affected) {
        const rules = family(row.record).rules
        const subscribers = new Set<Binding>()
        for (const key of event === "change" ? Array.from(fields, (k) => "." + k) : [event]) {
          for (const binding of rules.get(key) ?? []) subscribers.add(binding)
        }
        for (const binding of row.members) subscribers.add(binding)
        for (const binding of subscribers) {
          if (binding === supplier || supplied.has(binding)) continue
          for (const rule of binding.entry.def.sharing!.refetchOn ?? []) {
            if (
              rule.record !== row.record || rule.event !== event ||
              rule.scope === "members" && !row.members.has(binding)
            ) continue
            if (rule.fields) {
              if (!rule.fields.some((k) => fields.has(k))) continue
              // A relation cell holds internal links. Its public child
              // projection is unknown here, so conservatively match it.
              if (rule.when && !rule.fields.some((key) => Object.hasOwn(row.record.refs, key))) {
                const a = readFields(before, rule.fields)
                const b = readFields(row.facts, rule.fields)
                if (a && b && !rule.when(a, b, binding.entry.args)) continue
              }
            }
            retry.add(binding.entry)
            break
          }
        }
      }
      if (supplier) dirty.add(supplier)
      for (const binding of supplied) dirty.add(binding)
      for (const binding of dirty) {
        const { entry } = binding
        const was = previousSuccess(entry)
        const out = rebuild(binding, binding === supplier || supplied.has(binding), action === "optimistic")
        if (unavailable(out.value) && binding !== supplier && (was || action === "confirm" && entry.deferred)) {
          retry.add(entry)
        }
        if (out.value === deleted) binding.skeleton = missing
        if (deferred && binding.optimistic === deleted) holdRunning(deferred, entry)
      }
      // Only the patch mask needs replaying for a draft-only reference.
      if (drafts) { for (const binding of drafts) dirty.add(binding) }
      for (const binding of dirty) {
        trace(binding.entry, source, binding === supplier && binding.stale ? "stale" : action, Array.from(changed))
        if (binding !== supplier && !supplied.has(binding) && !deferred?.has(binding.entry)) host.emit(binding.entry)
      }
      for (const entry of retry) trace(entry, source, "refetch", Array.from(changed))
      for (const child of released ?? []) {
        child.pins--
        collect(child)
      }
      for (const row of affected.keys()) collect(row)
      for (const row of observed) collect(row)
      if (!coordinated && action !== "restore" && !host.settleOnce) retry.forEach((entry) => host.invalidate(entry))
      return retry
    }
    return { split, accept, flush, touch, remove, remember, retry, supplied, unpark }
  }

  const ingest = (
    entry: Entry,
    start: number,
    mode: "fetch" | "write" | "restore" | "append" | "stream",
    batch?: ReturnType<typeof transaction>,
    covered?: Set<Row>
  ) => {
    const binding = bindings.get(entry)
    if (!binding || entry.result?._tag !== "Success") return
    const { walk, root } = binding
    const value = entry.result.value
    const tx = batch ?? transaction(start, mode, binding)
    batch?.supplied.add(binding)
    if (mode !== "append") binding.token = {}
    binding.stale = false
    if (mode !== "restore") {
      host.fence()
    }
    const at = mode === "restore" ? entry.settledAt : host.now()
    const meta = { source: binding, start, at, expires: entry.settledAt + entry.staleMs, write: mode === "write" }
    if (mismatched(root, value)) {
      problem(entry.def.name + " returned a different identity")
      binding.skeleton = missing
    } else if (mode === "append" && Array.isArray(binding.skeleton)) {
      const next = tx.split(walk, value.slice(binding.skeleton.length), meta)
      binding.skeleton = binding.skeleton.concat(next)
    } else binding.skeleton = tx.split(walk, value, meta, covered)
    if (binding.skeleton === deleted || binding.skeleton === missing) {
      binding.skeleton = missing
      binding.stale = true
    } else if (mode !== "write" && mode !== "restore") {
      binding.authorizedAt = start
      host.denied.delete(requestKey(entry.def, entry.argsKey))
    }
    if (!batch) tx.flush()
  }

  const pending = new Map<number, { rows: Set<Row>; entries: Set<Entry> }>()
  // A watch already fetching at issue time goes through the same restart
  // check as an invalidation. Leave imperative requests free to supply evidence.
  const imperative = (trigger: Query.Trigger) => trigger === "get" || trigger === "prefetch"
  const holdRunning = (entries: Set<Entry>, entry: Entry) => {
    if (entry.watchers.size && entry.fetch && !imperative(entry.fetch.trigger)) entries.add(entry)
  }
  // Enroll a blocked watch in the deleting Command's normal deferred-fetch
  // check. Rollback rechecks freshness, confirmation invalidates the root.
  const suspend = (entry: Entry, trigger: Query.Trigger) => {
    // Imperative reads can still supply evidence for rollback.
    if (!pending.size || imperative(trigger)) return false
    const binding = bindings.get(entry)
    if (!binding) return false
    const defer = (row: Row) => {
      for (const [start, patches] of row.pending) {
        if (!patches.some((patch) => !patch.changes)) continue
        if (binding.suspendedBy !== start) {
          releaseSuspension(binding)
          pending.get(start)!.entries.add(entry)
          binding.suspendedBy = start
        }
        return true
      }
      return false
    }
    if (binding.optimistic === deleted) {
      for (const row of binding.deps.keys()) if (defer(row)) return true
    }
    // A cold or incomplete root can be identified before it has any facts.
    const root = binding.root
    if (root) {
      const row = family(root.record).rows.get(rootKey(root))
      if (row && defer(row)) return true
    }
    // Another Command may have confirmed the same deletion. Its replacement
    // fetch discharges the obligation even if the first Command is still live.
    releaseSuspension(binding)
    return false
  }
  const issue = (
    start: number,
    patches: ReadonlyArray<Query.Patch>,
    entries: Set<Entry>,
    install: () => void
  ) => {
    const tx = transaction(start, "optimistic")
    const rows = new Set<Row>()
    try {
      for (const patch of patches) {
        if (patch._tag !== "RecordPatch") continue
        const row = lookup(patch.record, patch.id)
        if (row.removed) {
          collect(row)
          continue
        }
        rows.add(row)
        let list = row.pending.get(start)
        if (!list) row.pending.set(start, list = [])
        list.push(patch)
        if (patch.changes) { for (const key of Object.keys(patch.changes)) tx.touch(row, key) }
        else {
          tx.touch(row)
          for (const entry of family(row.record).roots.get(row.key) ?? []) holdRunning(entries, entry)
        }
      }
      // Request patches run last, against the same pending layers as replay.
      // Keep all bindings and watchers untouched until every callback succeeds.
      install()
    } catch (error) {
      for (const row of rows) {
        row.pending.delete(start)
        collect(row)
      }
      throw error
    }
    pending.set(start, { rows, entries })
    tx.flush(false, entries)
  }

  const finish = (
    start: number,
    writes: ReadonlyArray<Query.Write> | undefined,
    requests?: ReadonlySet<Entry>
  ): Set<Entry> => {
    const tx = transaction(start, writes ? "confirm" : "rollback")
    const covered = new Set<Row>()
    const rows = pending.get(start)?.rows
    pending.delete(start)
    const meta = { start, at: host.now(), expires: Infinity, write: true }
    if (writes) {
      host.fence()
      if (requests) { for (const entry of requests) ingest(entry, start, "write", tx, covered) }
      for (const write of writes) {
        if (write._tag !== "RecordWrite") continue
        const record = write.record
        if (write.kind === "removed") {
          const row = lookup(record, write.id)
          covered.add(row)
          tx.remove(row)
        } else {
          tx.split(projection(record, write.schema), write.value, {
            ...meta,
            base: write.base,
            creation: write.kind === "created"
          }, covered)
        }
      }
    }
    for (const row of rows ?? []) {
      const patches = row.pending.get(start) ?? []
      row.pending.delete(start)
      for (const patch of patches) {
        const promote = writes && !covered.has(row)
        if (!patch.changes) {
          tx.touch(row)
          if (promote) tx.remove(row)
          continue
        }
        const values = new Map()
        for (const key of Object.keys(patch.changes)) {
          tx.touch(row, key)
          if (!promote) continue
          const old = row.facts.get(key)
          if (!old || old.writeStart > start) {
            // The server transition is unknown. Comparing the unchanged
            // cache value to itself would suppress boundary subscriptions.
            const change = tx.remember(row)
            change.before.delete(key)
            change.fields.add(key)
            ;(row.unresolved ??= new Map()).set(key, ++sequence.last)
            for (const reader of readersOf(row, key)) tx.retry.add(reader.entry)
          } else values.set(key, predict(patch, key, old.value, start))
        }
        if (values.size) tx.accept({ ...meta, row, values, promotion: true })
      }
      // The initial input was safe to display under the pending layers, but
      // only authoritative field coverage can spare its sources a recheck.
      if (row.provisional) {
        for (const key of row.provisional) {
          if (pendingField(row, key)) continue
          row.provisional.delete(key)
          for (const reader of readersOf(row, key)) tx.retry.add(reader.entry)
        }
        if (!row.provisional.size) row.provisional = undefined
      }
      if (row.parked.size) {
        // Release only the fields whose last layer settled. Replaying the
        // whole response could reintroduce a superseded sibling field.
        const released = new Map<Offer, Map<string, any>>()
        for (const [key, offer] of row.parked) {
          if (pendingField(row, key)) continue
          tx.unpark(row, key, offer)
          // A read that predates a void success cannot certify its revision.
          if ((row.unresolved?.get(key) ?? 0) > offer.start) {
            if (offer.source && !offer.source.entry.removed) tx.retry.add(offer.source.entry)
            continue
          }
          let values = released.get(offer)
          if (!values) released.set(offer, values = new Map())
          values.set(key, offer.values.get(key))
        }
        const blocked = new Set(row.parked.values())
        for (const [offer, values] of released) {
          const revision = row.record.revision
          // A read can outrank even a successful Command. Recheck its
          // revision with still-pending siblings and matching source facts.
          if (revision && offer.values.has(revision)) {
            for (const [key, value] of offer.values) {
              const fact = row.facts.get(key)
              if (
                key === revision || row.parked.get(key) === offer ||
                fact?.start === offer.start && Equal.equals(fact.value, value)
              ) values.set(key, value)
            }
          }
          // The pending layer owns the evidence. An expired request can no
          // longer be credited with the result or scheduled for revalidation.
          const source = offer.source?.entry.removed ? undefined : offer.source
          tx.accept({ ...offer, values, source })
          if (source && !blocked.has(offer) && !covered.has(row)) tx.retry.add(source.entry)
        }
      }
    }
    const retry = tx.flush(true)
    for (const row of rows ?? []) collect(row)
    // A confirmed run hands its retries to the caller, which folds them into its own invalidation.
    if (!writes && !host.settleOnce) retry.forEach((entry) => host.invalidate(entry))
    return retry
  }

  const maskValue = (walk: Walk, root: Root | undefined, value: any, start: number, prior?: any, binding?: Binding) => {
    const mask: Visit = (shape, input, previous) => {
      const record = shape.record!
      const group = family(record)
      const key = record.key(record.identity(input))
      const row = group.rows.get(key)
      const mark = row ?? history(group, key)
      if (mark?.removed) return deleted
      // Subscribe before hiding a pending deletion so rollback can restore it.
      if (binding && !row?.members.has(binding)) {
        index(group.drafts, key).add(binding)
        index(binding.draftKeys ??= new Map(), group).add(key)
      }
      if (row && Array.from(row.pending.values()).some((ps) => ps.some((p) => !p.changes))) return deleted
      // An older draft cannot introduce or edit a replacement. A reference
      // already present in the masked input still belongs to the current view.
      if (start < (mark?.barrier ?? group.compactedAt)) {
        return previous && record.key(record.identity(previous)) === key ? previous : deleted
      }
      return object(shape, input, mask, previous)
    }
    if (mismatched(root, value)) return missing
    return walk(value, mask, prior)
  }
  const outdated = (binding: Binding) => {
    if (binding.stale) return true
    for (const [row, keys] of binding.deps) {
      for (const key of keys) {
        if (row.record.keys.includes(key)) continue
        const fact = row.facts.get(key)
        if (!fact || !compatible(row, key, fact, binding)) return true
      }
    }
    return false
  }
  const stale = (entry: Entry) => {
    if (!entry.def.sharing || entry.result?._tag !== "Success") return false
    const binding = bindings.get(entry)
    return !binding || outdated(binding)
  }
  // Any later commit discards the saved snapshot. Save an entry only when it
  // leaves the cache, so the snapshot holds the view its readers last had.
  const persist = (binding: Binding) => {
    const { entry } = binding
    const result = previousSuccess(entry)
    if (
      entry.def.persist && result && binding.skeleton !== missing && !entry.invalidated && !entry.obsolete &&
      !outdated(binding)
    ) host.save(entry, result)
  }

  return {
    bind,
    wasAuthorized: (def: Entry["def"], argsKey: string, entry: Entry | undefined) =>
      entry ? !!bindings.get(entry)?.authorizedAt : evictedAuthorizations.has(requestKey(def, argsKey)),
    refresh: (entry: Entry, isStale: (entry: Entry) => boolean) => {
      const binding = bindings.get(entry)
      if (!binding || entry.result?._tag !== "Success") return
      if (host.settleOnce && stale(entry)) {
        clear(entry)
        entry.result = undefined
      } else if (binding.root && !binding.stale && isStale(entry)) reuse(binding)
    },
    clear,
    close: () => bindings.forEach(persist),
    drop,
    issue,
    suspend,
    finish,
    ingest,
    reset: (entry: Entry) => {
      const b = bindings.get(entry)
      if (b && Array.isArray(b.skeleton)) {
        b.skeleton = b.skeleton.slice(0, 1)
        rebuild(b)
      }
    },
    stale,
    optimistic: (entry: Entry, server: AsyncResult.AsyncResult<any, any>, preview: boolean) => {
      const binding = bindings.get(entry)
      if (!binding) return
      let value = binding.optimistic
      if (preview && server._tag === "Success") {
        // A preview reads pending changes without replacing the binding's live dependencies.
        const predicted = render(undefined, binding.walk, binding.skeleton, true, value, server.value)
        if (!predicted.patched) return
        value = predicted.value
      } else releaseDraft(binding)
      if (value === undefined || server._tag === "Initial") return
      if (server._tag === "Failure") {
        return AsyncResult.failure(server.cause, {
          waiting: server.waiting,
          previousSuccess: unavailable(value) ?
            Option.none() :
            Option.map(server.previousSuccess, (previous) => AsyncResult.success(value, previous))
        })
      }
      return unavailable(value) ? AsyncResult.initial(server.waiting) : AsyncResult.success(value, server)
    },
    maskPatch: (entry: Entry, value: any, previous: any, start = sequence.last, preview = true) => {
      const binding = bindings.get(entry)!
      // Preview current generations without subscribing until the run is installed.
      return maskValue(binding.walk, binding.root, value, start, previous, preview ? undefined : binding)
    },
    mask: (def: Entry["def"], args: unknown, value: any, start: number) => {
      const root = def.sharing!.reuse?.(args)
      return maskValue(planFor(def, root), root, value, start)
    },
    unavailable,
    peek: (record: Entity, schema: Schema.Top, id: unknown) => {
      const row = family(record).rows.get(record.key(id))
      if (!row?.facts.size) return Option.none()
      const result = render(undefined, projection(record, schema), { record, id }, true)
      return unavailable(result.value) ? Option.none() : Option.some(result.value)
    },
    observe: (record: Entity, schema: Schema.Top, value: unknown) => {
      const start = ++sequence.last
      host.fence()
      const tx = transaction(start, "observe")
      tx.split(projection(record, schema), value, { start, at: host.now(), expires: 0, observation: true })
      tx.flush()
    }
  }
}
