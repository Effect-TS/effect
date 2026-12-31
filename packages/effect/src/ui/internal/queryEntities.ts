/** @internal */
import * as Option from "../../Option.ts"
import * as AsyncResult from "../../reactivity/AsyncResult.ts"
import type * as Schema from "../../Schema.ts"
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

const id = (info: Selection, row: any) => info.composite ? info.keys.map((k) => row[k]) : row[info.keys[0]]

const keyOf = (info: Selection, id: unknown) => "@" + canonical([info.name, id])
const target = (selection: Selection, id: unknown): Target => ({ selection, key: keyOf(selection, id) })

// Paths belong to an immutable response, never to the cache or a global record table.
interface Path {
  readonly selection: Selection
  readonly steps: ReadonlyArray<PropertyKey>
}
type Index = Map<string, Array<Path>>
type Visit = (value: any, path: Array<PropertyKey>, index: Index) => void
interface Plan {
  readonly unsupported: boolean
  readonly index: (value: any) => Index | undefined
}

const plans = new WeakMap<AST.AST, Plan>()
const plan = (schema: Schema.Constraint): Plan => {
  const known = plans.get(schema.ast)
  if (known) return known
  let unsupported = false
  const seen = new Set<AST.AST>()
  const compile = (ast: AST.AST, supported: boolean): Visit | undefined => {
    if (seen.has(ast)) return
    seen.add(ast)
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
    seen.delete(ast)
    if (visits.length > 0) {
      return (value, path, index) => {
        if (value == null) return
        for (const visit of visits) visit(value, path, index)
      }
    }
  }
  const visit = compile(schema.ast, true)
  const indexes = new WeakMap<object, Index>()
  const result: Plan = {
    unsupported,
    index(value) {
      if (!visit || !value || typeof value !== "object") return
      let index = indexes.get(value)
      if (!index) {
        index = new Map()
        visit(value, [], index)
        indexes.set(value, index)
      }
      return index
    }
  }
  plans.set(schema.ast, result)
  return result
}

const matches = (schema: Schema.Top, value: unknown, op: Target) =>
  plan(schema).index(value)?.get(op.key)?.some((path) => path.selection.source === op.selection.source) === true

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
  isSchemaClass(row) ? new row.constructor(fields, { disableChecks: true }) : fields

const isSchemaClass = (row: any) => row.constructor?.fields !== undefined && row.constructor.ast?._tag === "Declaration"

const apply = (
  schema: Schema.Top,
  value: unknown,
  op: RecordPatch | RecordSet,
  cache?: Cache,
  issue = 0
) => {
  let covered = true
  let found = false
  for (const path of plan(schema).index(value)?.get(op.key) ?? []) {
    if (path.selection.source !== op.selection.source) continue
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
      return copy ? rebuild(row, copy) : row
    })
  }
  return { value, covered, found }
}

// Only live runs and in-flight requests retain operations. There is no record store.
type Cache = Map<string, number>
type Entry = Query.Entry
type Run = Query.Run
type Success = AsyncResult.Success<any, any>

const hits = (entry: Entry, records: Run["targets"]["records"]) => {
  if (!records) return false
  const success = successOf(entry.result)
  return success !== undefined && records.some((op) => matches(entry.def.success, success.value, op))
}

const savedMatch = (records: Run["targets"]["records"]) => {
  if (!records) return
  const keys = new Set(records.map((op) => op.key))
  return (saved: ReadonlyArray<string> | undefined) => saved?.some((key) => keys.has(key))
}

type PatchRec = Entry["patches"][number]
// Track confirmations on the run, including for entries that attach after the write.
type Pending = Map<RecordPatch, Set<string>>
const pending = new WeakMap<Cache, Map<Run, Pending>>()
type Guard = RecordTarget | RecordPatch | {
  readonly _tag: "Write"
  readonly set: RecordSet
  readonly cache: Cache
  readonly issue: number
}
const late = new WeakMap<object, Array<Guard>>()
const stale = new WeakSet<Entry>()

// Cache notifications are synchronous, including those before CommandStarted.
// Restore the previous cause when a notification issues a nested Command.
const activeChanges = new WeakMap<QueryCache, MessageLog.QueryChanged["run"]>()
const activeChange = (cache: QueryCache) => activeChanges.get(cache)
const trace = (
  cache: QueryCache,
  issued: MessageLog.Issued,
  options: Parameters<QueryCache["beginRun"]>[0]
) => {
  const during = <A>(phase: "optimistic" | "write" | "rollback", f: () => A): A => {
    const previous = activeChanges.get(cache)
    activeChanges.set(cache, { issued, phase })
    try {
      return f()
    } finally {
      activeChanges.set(cache, previous)
    }
  }
  return during("optimistic", () =>
    cache.beginRun({
      ...options,
      issued,
      wrapFinish: (finish) => (exit) => during(exit._tag === "Success" ? "write" : "rollback", () => finish(exit))
    }))
}

const origins = new WeakMap<Run, MessageLog.Issued>()
const origin = (entry: Entry): MessageLog.QueryChanged["run"] => {
  for (let i = entry.patches.length - 1; i >= 0; i--) {
    const owner = entry.patches[i]
    if (!owner.live || owner.patch._tag !== "RecordPatch") continue
    const issued = origins.get(owner.run)
    if (issued) return { issued, phase: "optimistic" }
  }
  return undefined
}

const begin = (cache: Cache, run: Run, optimistic: ReadonlyArray<Query.Patch>, issued?: MessageLog.Issued) => {
  const patches = optimistic.filter((p) => p._tag === "RecordPatch")
  if (patches.length === 0) return
  if (issued) origins.set(run, issued)
  let runs = pending.get(cache)
  if (!runs) pending.set(cache, runs = new Map())
  runs.set(run, new Map(patches.map((patch) => [patch, new Set<string>()])))
}

const attach = (cache: Cache, entry: Entry) => {
  const runs = pending.get(cache)
  if (!runs?.size) return
  const success = successOf(entry.result)
  if (!success) return
  for (const [run, patches] of runs) {
    if (run.done) continue
    for (const patch of patches.keys()) {
      if (
        !matches(entry.def.success, success.value, patch) ||
        entry.patches.some((p) => p.run === run && p.patch === patch)
      ) continue
      entry.patches.push({ run, patch, live: true })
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
  for (const [patch, fields] of patches) {
    if (!fields.size) continue
    const confirmed = Array.from(fields)
    for (const entry of run.entries) {
      entry.patches = entry.patches.flatMap((rec) =>
        rec.run === run && rec.patch === patch ? remaining(rec, confirmed) : rec
      )
    }
  }
}

// A cold search may already be in flight when a write lands. Retain the
// returned selection only as long as that particular request can race it.
const guard = (fetch: object, write: Guard) => {
  const writes = late.get(fetch)
  if (writes) writes.push(write)
  else late.set(fetch, [write])
}

const reconcile = (entry: Entry, fetch: object, value: unknown) => {
  const writes = late.get(fetch)
  if (!writes) return value
  late.delete(fetch)
  for (const write of writes) {
    if (write._tag !== "Write") {
      // Match open streams: only an explicit invalidation reopens one.
      if (entry.def.live && write._tag === "RecordPatch") continue
      if (matches(entry.def.success, value, write)) stale.add(entry)
      continue
    }
    const result = apply(entry.def.success, value, write.set, write.cache, write.issue)
    if (result.found && !entry.def.live) stale.add(entry)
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
  for (const key of plan(schema).index(value)?.keys() ?? []) {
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
  save: (entry: Entry, success: Success, existingOnly: boolean) => void,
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
      for (const [patch, fields] of patches) {
        if (patch.key !== set.key || patch.selection.source !== set.selection.source) continue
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
            rec.live || rec.run.issue > run.issue || patch._tag !== "RecordPatch" || patch.key !== set.key ||
            patch.selection.source !== set.selection.source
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
    // A refresh may still be pending or have failed after invalidation removed the saved result.
    save(entry, success, entry.def.clearOnInvalidate === true && (entry.invalidated || result._tag === "Failure"))
    publish(entry, covered && !skipped && !entry.patches.some((p) => p.run === run))
  }
}

export const operations = {
  plan,
  target,
  id,
  matches,
  hits,
  savedMatch,
  apply,
  begin,
  origin,
  trace,
  activeChange,
  attach,
  finish,
  commit,
  guard,
  reconcile,
  stale,
  mark,
  superseded,
  outdated
}
