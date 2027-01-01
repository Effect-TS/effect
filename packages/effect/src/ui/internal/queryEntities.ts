/** @internal */
import * as Equal from "../../Equal.ts"
import { memoize } from "../../Function.ts"
import * as Option from "../../Option.ts"
import * as AsyncResult from "../../reactivity/AsyncResult.ts"
import * as Schema from "../../Schema.ts"
import * as AST from "../../SchemaAST.ts"
import type * as MessageLog from "../MessageLog.ts"
import type * as Query from "../Query.ts"
import { type Cache as QueryCache, canonical, sequence, successOf, withSuccess } from "./queryCore.ts"

export const identity = "~effect/ui/QueryEntity"

export interface Selection {
  readonly name: string
  readonly keys: ReadonlyArray<string>
  readonly fields: ReadonlyArray<string>
  readonly source: Schema.Struct.Fields
  readonly composite: boolean
}

interface Target {
  readonly selection: Selection
  readonly key: string
}
export interface RecordTarget extends Target {
  readonly _tag: "Record"
}
export interface RecordPatch extends Target {
  readonly _tag: "RecordPatch"
  readonly fields: Readonly<Record<string, ((value: any) => any) | undefined>>
}
export interface RecordSet extends Target {
  readonly _tag: "RecordSet"
  readonly value: any
}

/** @internal */
export const id = (info: Selection, row: any) => info.composite ? info.keys.map((k) => row[k]) : row[info.keys[0]]

// Selections of one schema share its source. Distinct sources can have
// the same name and IDs, even in the same response.
const sources = new WeakMap<Selection["source"], number>()
let nextSource = 0
const keyOf = (info: Selection, id: unknown) => {
  let source = sources.get(info.source)
  if (source === undefined) sources.set(info.source, source = ++nextSource)
  return source + "@" + canonical([info.name, id])
}

// Persistence tags must be stable across reloads, independent of registration order.
const persistentKey = (key: string) => key.slice(key.indexOf("@"))
const tag = (op: Target) => persistentKey(op.key)

/** @internal */
export const target = (selection: Selection, id: unknown): Target => ({ selection, key: keyOf(selection, id) })

const sameRecord = (a: Target, b: Target) => a.key === b.key

// Paths belong to an immutable response, never to the cache or a global record table.
interface Path {
  readonly selection: Selection
  readonly steps: ReadonlyArray<PropertyKey>
}
type Index = Map<string, Array<Path>>
type Visit = (value: any, path: Array<PropertyKey>, index: Index) => void
interface Plan {
  readonly unsupported: boolean
  /** Absent when no record can be found. */
  readonly visit: Visit | undefined
  readonly indexes: WeakMap<object, Index>
}

const planOf = memoize((root: AST.AST): Plan => {
  let unsupported = false
  // Only Suspend makes a cycle, and nothing below one is supported.
  const checked = new Set<AST.AST>()
  const compile = (ast: AST.AST, supported: boolean): Visit | undefined => {
    if (!supported) {
      if (checked.has(ast)) return
      checked.add(ast)
    }
    const info = ast.annotations?.[identity] as Selection | undefined
    if (info && !supported) unsupported = true
    const visits: Array<Visit> = []
    if (info && supported) {
      visits.push((row, path, index) => {
        // Untyped callers can supply a schema with an optional identity.
        // A row without a complete identity cannot match a record operation.
        if (info.keys.some((key) => row[key] === undefined)) return
        const key = keyOf(info, id(info, row))
        let paths = index.get(key)
        if (!paths) index.set(key, paths = [])
        paths.push({ selection: info, steps: path.slice() })
      })
    }
    const field = (name: PropertyKey, child: AST.AST) => {
      const visit = compile(child, supported)
      if (visit) {
        visits.push((row, path, index) => {
          path.push(name)
          visit(row[name], path, index)
          path.pop()
        })
      }
    }
    switch (ast._tag) {
      case "Objects":
        for (const p of ast.propertySignatures) field(p.name, p.type)
        for (const p of ast.indexSignatures) compile(p.type, false)
        break
      case "Arrays": {
        ast.elements.forEach((child, i) => field(i, child))
        const [rest, ...tail] = ast.rest
        if (rest) {
          const visit = compile(rest, supported)
          const suffix = tail.map((child) => compile(child, supported))
          if (visit || suffix.some(Boolean)) {
            visits.push((rows, path, index) => {
              const end = rows.length - tail.length
              for (let i = ast.elements.length; i < rows.length; i++) {
                path.push(i)
                const item = i < end ? visit : suffix[i - end]
                item?.(rows[i], path, index)
                path.pop()
              }
            })
          }
        }
        break
      }
      case "Union": {
        const types = ast.types.filter((t) => t._tag !== "Null" && t._tag !== "Undefined")
        for (const type of types) {
          const visit = compile(type, supported && types.length === 1)
          if (visit) visits.push(visit)
        }
        break
      }
      case "Declaration": {
        if ((ast.annotations?.representation as { id?: string } | undefined)?.id === "effect/schema/Option") {
          field("value", ast.typeParameters[0])
        } else {
          const isClass = AST.getConstructorDescriptor(ast) !== undefined
          for (const param of ast.typeParameters) {
            const visit = compile(param, supported && isClass)
            if (visit) visits.push(visit)
          }
        }
        break
      }
      case "Suspend":
        compile(ast.thunk(), false)
        break
    }
    if (visits.length > 0) {
      return (value, path, index) => {
        if (value == null) return
        for (const visit of visits) visit(value, path, index)
      }
    }
  }
  const visit = compile(root, true)
  return { unsupported, visit, indexes: new WeakMap() }
})
const plan = (schema: Schema.Constraint) => planOf(schema.ast)

const indexOf = (schema: Schema.Constraint, value: any): Index | undefined => {
  const { visit, indexes } = plan(schema)
  if (!visit || !value || typeof value !== "object") return
  let index = indexes.get(value)
  if (!index) {
    visit(value, [], index = new Map())
    indexes.set(value, index)
  }
  return index
}

const keys = (schema: Schema.Constraint, value: unknown): ReadonlyArray<string> =>
  Array.from(indexOf(schema, value)?.keys() ?? [], persistentKey)

const matches = (schema: Schema.Top, value: unknown, op: Target) => indexOf(schema, value)?.has(op.key) === true

// Updaters which only receive primitives can't mutate the stored value.
const mutable = (schema: Schema.Top, value: unknown, op: RecordPatch) =>
  indexOf(schema, value)?.get(op.key)?.some((path) => {
    const row = path.steps.reduce((v: any, step) => v[step], value)
    return Object.keys(op.fields).some((field) => row[field] !== null && typeof row[field] === "object")
  }) === true

// Rebuild only the ancestors of the changed field, including Option and class instances.
const replace = (row: any, steps: ReadonlyArray<PropertyKey>, at: number, update: (row: any) => any): any => {
  if (at === steps.length) return update(row)
  const name = steps[at]
  const next = replace(row[name], steps, at + 1, update)
  if (next === row[name]) return row
  if (Option.isOption(row)) return Option.some(next)
  if (Array.isArray(row)) {
    const copy = row.slice()
    copy[name as number] = next
    return copy
  }
  return rebuild(row, { ...row, [name]: next })
}

const rebuild = (row: any, fields: any) =>
  Schema.isSchema(row.constructor) ? Schema.makeClassTrusted(row.constructor as any, fields) : fields

// Where each record sits. An index stays valid while the layout is the same.
const layout = (schema: Schema.Constraint, value: unknown) =>
  Array.from(indexOf(schema, value) ?? [], ([key, paths]) => [key, paths.map((path) => path.steps)])

const apply = (
  schema: Schema.Top,
  value: unknown,
  op: RecordPatch | RecordSet,
  cache?: Cache,
  issue = 0
) => {
  let covered = true
  let found = false
  let moved = false
  const index = indexOf(schema, value)
  for (const path of index?.get(op.key) ?? []) {
    found = true
    value = replace(value, path.steps, 0, (row) => {
      let copy: any
      for (const field of path.selection.fields) {
        if (op._tag === "RecordPatch") {
          const update = Object.hasOwn(op.fields, field) && op.fields[field]
          if (!update || path.selection.keys.includes(field) || !Object.hasOwn(row, field)) continue
          const next = update(row[field])
          if (next !== row[field]) (copy ??= { ...row })[field] = next
        } else if (
          !op.selection.fields.includes(field) ||
          // A parent answer may predate a write to a nested record. Keep
          // that field and refetch without losing unrelated parent changes.
          (cache && row[field] !== op.value[field] && (
            superseded(cache, path.selection.source[field], row[field], issue, "!") ||
            superseded(cache, path.selection.source[field], op.value[field], issue, "!")
          ))
        ) {
          covered = false
        } else if (Object.hasOwn(op.value, field)) {
          if (op.value[field] !== row[field] || !Object.hasOwn(row, field)) {
            copy ??= { ...row }
            copy[field] = op.value[field]
          }
        } else if (Object.hasOwn(row, field)) {
          delete (copy ??= { ...row })[field]
        }
      }
      if (!copy) return row
      moved ||= path.selection.fields.some((field) =>
        copy[field] !== row[field] &&
        !Equal.equals(
          layout(path.selection.source[field], row[field]),
          layout(path.selection.source[field], copy[field])
        )
      )
      return rebuild(row, copy)
    })
  }
  // Repeated changes to a long list would otherwise index it again after each one.
  if (index && !moved) plan(schema).indexes.set(value as object, index)
  return { value, covered, found }
}

// Only live runs and in-flight requests retain operations. There is no record store.
type Cache = Map<string, number>
type Entry = Query.Entry
type Run = Query.Run
type Fetch = NonNullable<Entry["fetch"]>
type Success = AsyncResult.Success<any, any>

type PatchRec = Entry["patches"][number]
// Track confirmations on the run, including for entries that attach after the write.
interface Pending {
  readonly patch: RecordPatch
  readonly position: number
  readonly fields: Set<string>
}
const pending = new WeakMap<Cache, Map<Run, Array<Pending>>>()

/** @internal */
export type Guard = RecordTarget | RecordPatch | {
  readonly _tag: "Write"
  readonly set: RecordSet
  readonly cache: Cache
  readonly issue: number
}

// Cache notifications are synchronous, including those before CommandStarted.
// Restore the previous cause when a notification issues a nested Command.
const trace = (
  cache: QueryCache,
  options: Parameters<QueryCache["beginRun"]>[0],
  command: MessageLog.Issued,
  session: string | undefined
) => {
  if (session === undefined || command.seq < 0) return cache.beginRun(options)
  const issued = { ...command, session }
  const during = <A>(phase: "optimistic" | "write" | "rollback", f: () => A): A => {
    const previous = cache.change
    cache.change = { issued, phase }
    try {
      return f()
    } finally {
      cache.change = previous
    }
  }
  return during("optimistic", () => {
    const handle = cache.beginRun({ ...options, issued })
    const finish = handle.finish
    handle.finish = (exit) => during(exit._tag === "Success" ? "write" : "rollback", () => finish(exit))
    return handle
  })
}

const origin = (entry: Entry): MessageLog.QueryChanged["run"] => {
  for (let i = entry.patches.length - 1; i >= 0; i--) {
    const owner = entry.patches[i]
    const { issued } = owner.run
    if (issued && !owner.run.done && owner.patch._tag === "RecordPatch") return { issued, phase: "optimistic" }
  }
}

const begin = (cache: Cache, run: Run, optimistic: ReadonlyArray<Query.Patch>) => {
  const patches: Array<Pending> = []
  for (const [position, patch] of optimistic.entries()) {
    if (patch._tag === "RecordPatch") patches.push({ patch, position, fields: new Set() })
  }
  if (patches.length === 0) return
  let runs = pending.get(cache)
  if (!runs) pending.set(cache, runs = new Map())
  runs.set(run, patches)
}

const attach = (
  cache: Cache,
  entry: Entry,
  applyPatch: (patch: Query.Patch, def: Entry["def"], args: unknown, value: unknown) => unknown
) => {
  const runs = pending.get(cache)
  if (!runs?.size) return
  const success = successOf(entry.result)
  if (!success || !plan(entry.def.success).visit) return
  // Merge by issue and declared position. A request patch can remove or
  // reintroduce a record, and the same patch object can occur more than once.
  let i = 0
  let applied = 0
  let value = success.value
  for (const [run, patches] of runs) {
    for (const { patch, position } of patches) {
      while (i < entry.patches.length) {
        const current = entry.patches[i]
        if (current.run.issue > run.issue || (current.run === run && current.position >= position)) break
        i++
      }
      const current = entry.patches[i]
      if (current?.run === run && current.position === position) continue
      // A rollback can change what earlier patches produce. Replay only the
      // prefix needed to match a missing occurrence, once per attachment pass.
      while (applied < i) {
        try {
          value = applyPatch(entry.patches[applied].patch, entry.def, entry.args, value)
          applied++
        } catch {
          // As in patchedViewOf, drop a patch that throws on replay.
          entry.patches.splice(applied, 1)
          i--
        }
      }
      if (!matches(entry.def.success, value, patch)) continue
      entry.patches.splice(i, 0, { run, patch, position })
      run.entries.add(entry)
    }
  }
}

// A live patch remains visible until its own acknowledgement. Once it
// settles, retain only fields that no newer answer has confirmed.
const remaining = (rec: PatchRec, fields: ReadonlyArray<string>): PatchRec | [] => {
  if (!fields.length || rec.patch._tag !== "RecordPatch") return rec
  const rest = Object.entries(rec.patch.fields).filter(([field]) => !fields.includes(field))
  return rest.length ? { ...rec, patch: { ...rec.patch, fields: Object.fromEntries(rest) } } : []
}

const finish = (cache: Cache, run: Run) => {
  const runs = pending.get(cache)
  const patches = runs?.get(run)
  if (!patches) return
  runs!.delete(run)
  for (const { position, fields } of patches) {
    if (!fields.size) continue
    const confirmed = Array.from(fields)
    for (const entry of run.entries) {
      entry.patches = entry.patches.flatMap((rec) =>
        rec.run === run && rec.position === position ? remaining(rec, confirmed) : rec
      )
    }
  }
}

// A cold search may already be in flight when a write lands. Retain the
// returned selection only as long as that particular request can race it.
const guard = (fetch: Fetch, write: Guard) => {
  ;(fetch.guards ??= []).push(write)
}

const reconcile = (entry: Entry, fetch: Fetch, value: unknown) => {
  const writes = fetch.guards
  if (!writes) return value
  fetch.guards = undefined
  for (const write of writes) {
    if (write._tag !== "Write") {
      // Match open streams: only an explicit invalidation reopens one.
      if (entry.def.live && write._tag === "RecordPatch") continue
      if (matches(entry.def.success, value, write)) entry.recheck = true
      continue
    }
    const result = apply(entry.def.success, value, write.set, write.cache, write.issue)
    if (result.found && !entry.def.live) entry.recheck = true
    value = result.value
  }
  return value
}

// Revisions fence history and hydration. Issue order fences Command answers.
// Both outlive eviction, in separate namespaces of the cache's invalidation map.
const mark = (cache: Cache, key: string, revision: number, issue: number) => {
  cache.set(key, revision)
  if (issue > (cache.get("!" + key) ?? 0)) cache.set("!" + key, issue)
}

const superseded = (cache: Cache, schema: Schema.Constraint, value: unknown, since: number, prefix = "") => {
  if (cache.size === 0) return false
  for (const key of indexOf(schema, value)?.keys() ?? []) {
    if ((cache.get(prefix + key) ?? 0) > since) return true
  }
  return false
}

const outdated = (cache: Cache, entry: Entry, value: unknown, issue: number) =>
  superseded(cache, entry.def.success, value, issue, "!") ||
  superseded(cache, entry.def.success, successOf(entry.result)?.value, issue, "!")

// Apply all returned records to a given request before any watcher sees it.
const commit = (
  cache: Cache,
  run: Run,
  writes: ReadonlyArray<Query.Write>,
  entries: () => ReadonlyArray<Entry>,
  skippedEntries: Set<Entry>,
  save: (entry: Entry, success: Success) => void,
  publish: (entry: Entry, covered: boolean) => void
) => {
  const sets = writes.filter((w) => w._tag === "RecordSet")
  if (!sets.length) return
  const runs = pending.get(cache)
  for (const set of sets) {
    mark(cache, set.key, ++sequence.last, run.issue)
    if (!runs || cache.get("!" + set.key)! > run.issue) continue
    for (const [owner, patches] of runs) {
      if (owner.issue >= run.issue) continue
      for (const { patch, fields } of patches) {
        if (!sameRecord(patch, set)) continue
        for (const field of set.selection.fields) fields.add(field)
      }
    }
  }
  for (const entry of entries()) {
    const result = entry.result
    const previous = successOf(result)
    let value = previous?.value
    let changed = false
    let covered = true
    let skipped = false
    for (const set of sets) {
      const outdated = cache.get("!" + set.key)! > run.issue || entry.reached > run.issue
      if (entry.fetch && !outdated) guard(entry.fetch, { _tag: "Write", set, cache, issue: run.issue })
      if (!matches(entry.def.success, value, set)) continue
      // A confirmation supersedes settled patches to the fields it returned.
      // Live holds still need their own acknowledgement or rollback.
      if (entry.patches.length) {
        entry.patches = entry.patches.flatMap((rec) => {
          const patch = rec.patch
          if (
            !rec.run.done || rec.run.issue > run.issue || patch._tag !== "RecordPatch" ||
            !sameRecord(patch, set)
          ) {
            return rec
          }
          if (rec.run === run) return []
          return outdated ? rec : remaining(rec, set.selection.fields)
        })
      }
      if (outdated) {
        skipped = true
        continue
      }
      const result = apply(entry.def.success, value, set, cache, run.issue)
      value = result.value
      changed = true
      covered &&= result.covered
    }
    if (!changed || !result || !previous) {
      if (skipped) skippedEntries.add(entry)
      continue
    }
    // Replace the visible copy without settling the request or renewing its timers.
    const success = AsyncResult.success(value, previous)
    entry.result = withSuccess(result, success)
    save(entry, success)
    publish(entry, covered && !skipped && !entry.patches.some((p) => p.run === run))
  }
}

/**
 * Story uses this to determine whether a request needs a refetch to confirm
 * the changes from a Command.
 *
 * @internal
 */
export const unconfirmed = (
  schema: Schema.Top,
  value: unknown,
  optimistic: ReadonlyArray<Query.Patch>,
  writes: ReadonlyArray<Query.Write>
) => {
  const sets = writes.filter((w) => w._tag === "RecordSet")
  return sets.some((set) => !apply(schema, value, set).covered) ||
    optimistic.some((p) =>
      p._tag === "RecordPatch" && matches(schema, value, p) &&
      !sets.some((set) => sameRecord(set, p))
    )
}

/** @internal */
export const operations = {
  plan,
  keys,
  tag,
  matches,
  mutable,
  apply,
  begin,
  origin,
  trace,
  attach,
  finish,
  commit,
  guard,
  reconcile,
  mark,
  superseded,
  outdated
}
