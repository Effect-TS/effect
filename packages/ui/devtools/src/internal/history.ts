import type * as BrowserHost from "effect/ui/html/BrowserHost"
import * as MessageLog from "effect/ui/MessageLog"
import { Shared } from "./shared.ts"

type Entry = MessageLog.Entry | MessageLog.WireEntry

export interface Held {
  readonly path: string
  readonly model: unknown
  readonly props: unknown
  readonly queries: unknown
  readonly shared?: unknown
  readonly unmounted?: number | undefined
}

export type State = (path: string) => BrowserHost.Recorded | undefined

export interface History {
  readonly record: (entry: Entry) => void
  readonly clear: (session: string, upTo: number) => void
  readonly drop: (session: string) => void
  readonly holds: (session: string, seq: number) => boolean
  /** An entry held, shown or excluded. */
  readonly entry: (session: string, seq: number) => Entry | undefined
  /** Retained cause of a held shown `PropsChanged`, even after eviction. */
  readonly cause: (session: string, seq: number) => Entry | undefined
  /** The last seq recorded, excluded entries included. */
  readonly latest: (session: string) => number | undefined
  /**
   * Why a seq up to `latest` isn't held: older than every entry kept, in a
   * range that never arrived, or else an excluded entry not kept.
   */
  readonly missing: (
    session: string,
    seq: number
  ) => "evicted" | "skipped" | "excluded"
  readonly at: (session: string, seq: number) => State | undefined
  readonly instanceAt: (
    session: string,
    seq: number,
    instance: number
  ) => Held | "outside" | undefined
}

const merge = (queries: unknown, name: string, result: unknown) =>
  MessageLog.isPlaceholder(queries)
    ? queries
    : { ...(queries as object | undefined), [name]: result }

const apply = (
  states: Map<number, Held>,
  entry: Entry,
  reads?: Shared
) => {
  switch (entry._tag) {
    case "Waiting":
    case "Mounted":
    case "Update":
      states.set(entry.instance, {
        path: entry.path,
        props: entry.props,
        model: entry.model,
        queries: entry.queries ?? states.get(entry.instance)?.queries
      })
      return
    case "PropsChanged": {
      const held = states.get(entry.instance)
      if (held !== undefined) {
        states.set(entry.instance, { ...held, props: entry.props })
      }
      return
    }
    case "QueryChanged": {
      const held = states.get(entry.instance)
      if (held !== undefined) {
        states.set(entry.instance, {
          ...held,
          queries: merge(held.queries, entry.name, entry.result)
        })
      }
      return
    }
    case "Unmounted": {
      const held = states.get(entry.instance)
      if (reads !== undefined && held !== undefined) {
        states.set(entry.instance, { ...held, shared: reads.get(entry.instance), unmounted: entry.seq })
      } else states.delete(entry.instance)
      return
    }
  }
}

const isDirty = (dirty: ReadonlySet<string>, path: string) => {
  if (dirty.has(path)) return true
  for (const ancestor of dirty) {
    if (path.startsWith(ancestor + "/")) return true
  }
  return false
}

// The slot an excluded entry takes in its instance's coalesced entries.
const keyOf = (entry: Entry): string | undefined => {
  switch (entry._tag) {
    case "Waiting":
    case "Mounted":
    case "Update":
      return "state"
    case "PropsChanged":
      return "props"
    case "SharedBound":
      return "shared"
    case "QueryChanged":
      return "query:" + entry.name
  }
}

type StateEntry = Extract<
  Entry,
  { readonly _tag: "Waiting" | "Mounted" | "Update" }
>

// A state entry without query results keeps those of the one it replaces,
// with any kept `QueryChanged` newer than it applied.
const carryQueries = (
  entry: StateEntry,
  replaced: StateEntry,
  kept: ReadonlyMap<string, Entry>
): Entry => {
  if (entry.queries !== undefined || replaced.queries === undefined) {
    return entry
  }
  let queries: unknown = replaced.queries
  for (const changed of kept.values()) {
    if (changed._tag === "QueryChanged" && changed.seq > replaced.seq) {
      queries = merge(queries, changed.name, changed.result)
    }
  }
  return queries === undefined ? entry : { ...entry, queries } as Entry
}

const bindingStep = (entry: Entry) =>
  entry._tag === "SharedReleased" || entry._tag === "SharedChanged" && entry.source === entry.seq

const makeSession = (size: number) => {
  const base = new Map<number, Held>()
  const shared = new Shared()
  const entries = new Map<number, Entry>()
  // Only look ahead for readers that have a binding in the retained log.
  const lastBinding = new Map<number, number>()
  const shown = new Set<number>()
  const causes = new Map<number, Entry>()
  // Excluded entries since the last shown entry, keyed by slot per instance.
  const coalesced = new Map<number, Map<string, Entry>>()
  // Ranges of seqs that never arrived, kept until older than the entries held.
  const gaps: Array<readonly [number, number]> = []
  let floor = -Infinity
  let last = -Infinity
  // Instance numbers grow, so one above `settled` mounted since the last shown entry.
  let newest = -1
  let settled = -1
  let shownSeq = -Infinity
  const painting = new Set<string>()
  const drop = (oldest: Entry) => {
    entries.delete(oldest.seq)
    if (oldest._tag === "SharedBound" && lastBinding.get(oldest.instance) === oldest.seq) {
      lastBinding.delete(oldest.instance)
    }
    floor = oldest.seq
    shown.delete(oldest.seq)
    causes.delete(oldest.seq)
    const kept = "instance" in oldest
      ? coalesced.get(oldest.instance)
      : undefined
    if (kept !== undefined) {
      for (const [key, entry] of kept) {
        if (entry === oldest) kept.delete(key)
      }
    }
    apply(base, oldest)
    shared.apply(oldest)
    while (gaps.length > 0 && gaps[0]![1] < floor) gaps.shift()
  }
  const exclude = (entry: Entry & { readonly instance: number }) => {
    let kept = coalesced.get(entry.instance)
    if (entry._tag === "Unmounted") {
      // An instance that came and went between shown entries leaves no
      // trace, but for a mount a shown entry caused or one Clear folded.
      if (entry.instance > settled && !base.has(entry.instance)) {
        const mount = kept?.get("mount")
        const initial = kept?.get("initial")
        if (kept !== undefined) {
          for (const replaced of kept.values()) {
            if (replaced !== mount && replaced !== initial) entries.delete(replaced.seq)
          }
        }
        coalesced.delete(entry.instance)
        if (initial === undefined) lastBinding.delete(entry.instance)
        else lastBinding.set(entry.instance, initial.seq)
        if (mount === undefined) return
      }
      entries.set(entry.seq, entry)
      return
    }
    // Preserve only the first mount per path caused by a shown entry; Time
    // travel at that entry paints it and cannot use later mounts at that path.
    const causal = (entry._tag === "Mounted" || entry._tag === "Waiting") &&
      entry.causedBy !== undefined && entry.causedBy <= shownSeq &&
      !painting.has(entry.path)
    const initial = entry._tag === "SharedBound" && kept?.has("mount") && !kept.has("initial")
    const key = causal ? "mount" : initial ? "initial" : keyOf(entry)
    if (key === undefined) return
    if (causal) painting.add(entry.path)
    if (kept === undefined) coalesced.set(entry.instance, kept = new Map())
    const replaced = kept.get(key)
    if (replaced !== undefined) entries.delete(replaced.seq)
    const held = key === "state" && replaced !== undefined
      ? carryQueries(entry as StateEntry, replaced as StateEntry, kept)
      : entry
    kept.set(key, held)
    entries.set(held.seq, held)
  }
  const fold = (seq: number) => {
    const states = new Map(base)
    const reads = new Shared(shared)
    for (const entry of entries.values()) {
      if (entry.seq > seq) break
      apply(states, entry, reads)
      reads.apply(entry)
    }
    const selected = entries.get(seq)
    if (selected !== undefined && bindingStep(selected)) {
      // A bind logs its source openings and releases before the binding.
      let next = seq + 1
      let entry = entries.get(next)
      while (entry !== undefined && bindingStep(entry)) {
        reads.apply(entry)
        entry = entries.get(++next)
      }
      if (entry?._tag === "SharedBound") reads.apply(entry)
    }
    // From mount through the first binding, paint what this reader first saw.
    // Its Layer may change a source that other readers already see at this seq.
    const sharedAt = (instance: number) => {
      const value = reads.get(instance)
      if (value !== undefined) return value
      const until = lastBinding.get(instance)
      if (until === undefined || until <= seq) return
      const changes = new Map<number, unknown>()
      for (let next = seq + 1; next <= until; next++) {
        const entry = entries.get(next)
        if (entry === undefined) break
        if (entry._tag === "SharedChanged") changes.set(entry.source, entry.value)
        if (!("instance" in entry) || entry.instance !== instance) continue
        if (entry._tag === "SharedBound") return reads.resolve(entry.sources, changes)
        if (keyOf(entry) !== undefined || entry._tag === "Unmounted" || entry._tag === "Failed") break
      }
    }
    return { states, reads, sharedAt }
  }
  return {
    record: (entry: Entry) => {
      if (entry.seq <= last) return
      if (entry.seq > last + 1 && last !== -Infinity) {
        gaps.push([last + 1, entry.seq - 1])
      }
      last = entry.seq
      if ("instance" in entry) {
        newest = Math.max(newest, entry.instance)
        if (entry._tag === "SharedBound") lastBinding.set(entry.instance, entry.seq)
        if (entry.excluded === true) return exclude(entry)
      }
      coalesced.clear()
      painting.clear()
      settled = newest
      shownSeq = entry.seq
      entries.set(entry.seq, entry)
      shown.add(entry.seq)
      const cause = entry._tag === "PropsChanged" && entry.causedBy !== undefined
        ? entries.get(entry.causedBy)
        : undefined
      if (cause !== undefined) causes.set(entry.seq, cause)
      for (const oldest of entries.values()) {
        if (shown.size <= size) break
        drop(oldest)
      }
    },
    clear: (upTo: number) => {
      for (const oldest of entries.values()) {
        if (oldest.seq > upTo) break
        drop(oldest)
      }
    },
    holds: (seq: number) => shown.has(seq),
    entry: (seq: number) => entries.get(seq),
    cause: (seq: number) => causes.get(seq),
    latest: () => last,
    missing: (seq: number) =>
      seq <= floor
        ? "evicted" as const
        : gaps.some(([from, to]) => from <= seq && seq <= to)
        ? "skipped" as const
        : "excluded" as const,
    at: (seq: number): State => {
      const { states, reads, sharedAt } = fold(seq)
      const byPath = new Map<string, BrowserHost.Recorded>()
      for (const instance of Array.from(states.keys()).sort((a, b) => a - b)) {
        const { path, unmounted, ...recorded } = states.get(instance)!
        if (unmounted === undefined) {
          byPath.set(path, { ...recorded, shared: sharedAt(instance) } as BrowserHost.Recorded)
        }
      }
      // A render can log child mounts after the selected entry, even when their
      // cause is at or before it. Changes to a path or ancestor block reuse.
      const dirty = new Set<string>()
      const later = new Set<number>()
      for (const entry of entries.values()) {
        if (entry.seq <= seq) continue
        switch (entry._tag) {
          case "SharedChanged":
          case "SharedReleased":
            reads.apply(entry)
            break
          case "Mounted":
          case "Waiting":
            if (
              entry.causedBy !== undefined && entry.causedBy <= seq &&
              !byPath.has(entry.path) && !isDirty(dirty, entry.path)
            ) {
              later.add(entry.instance)
              byPath.set(entry.path, {
                props: entry.props,
                model: entry.model,
                queries: entry.queries
              } as BrowserHost.Recorded)
            }
            break
          case "SharedBound":
            if (later.delete(entry.instance)) {
              reads.apply(entry)
              byPath.set(
                entry.path,
                { ...byPath.get(entry.path)!, shared: reads.get(entry.instance) } as BrowserHost.Recorded
              )
            }
            break
          case "Update":
          case "PropsChanged":
          case "QueryChanged":
          case "Unmounted":
            dirty.add(entry.path)
            break
        }
      }
      return (path) => byPath.get(path)
    },
    instanceAt: (seq: number, instance: number): Held | "outside" | undefined => {
      if (seq < floor) return "outside"
      const { states, sharedAt } = fold(seq)
      const held = states.get(instance)
      if (held === undefined || held.unmounted !== undefined) return held
      return { ...held, shared: sharedAt(instance) }
    }
  }
}

export const make = (size: number): History => {
  const sessions = new Map<string, ReturnType<typeof makeSession>>()
  return {
    record: (entry) => {
      let session = sessions.get(entry.session)
      if (session === undefined) {
        sessions.set(entry.session, session = makeSession(size))
      }
      session.record(entry)
    },
    clear: (session, upTo) => {
      sessions.get(session)?.clear(upTo)
    },
    drop: (session) => {
      sessions.delete(session)
    },
    holds: (session, seq) => sessions.get(session)?.holds(seq) ?? false,
    entry: (session, seq) => sessions.get(session)?.entry(seq),
    cause: (session, seq) => sessions.get(session)?.cause(seq),
    latest: (session) => sessions.get(session)?.latest(),
    missing: (session, seq) => sessions.get(session)?.missing(seq) ?? "evicted",
    at: (session, seq) => {
      const held = sessions.get(session)
      return held === undefined || !held.holds(seq) ? undefined : held.at(seq)
    },
    instanceAt: (session, seq, instance) => sessions.get(session)?.instanceAt(seq, instance)
  }
}
