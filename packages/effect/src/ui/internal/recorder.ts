import type * as Clock from "../../Clock.ts"
import type * as Component from "../Component.ts"
import type * as MessageLog from "../MessageLog.ts"
import * as Kernel from "./kernel.ts"
import { boundOf } from "./queryCore.ts"
import { readsOf, record as sharedRecord } from "./shared.ts"
import type { Providing, Reading } from "./sharedRun.ts"

/** @internal */
export interface Recording {
  readonly record: Kernel.Recorder
  readonly step: <A>(f: () => A) => A
  readonly session: <A>(f: () => A) => A
  readonly follow: NonNullable<Kernel.Tree["follow"]>
  readonly apart: NonNullable<Kernel.Tree["apart"]>
  /** Absent when nothing records. */
  readonly origin?: (() => number | undefined) | undefined
  readonly under?: (<A>(cause: number | undefined, f: () => A) => A) | undefined
  readonly tree: (
    draft: { readonly _tag: string; readonly [field: string]: unknown }
  ) => void
  readonly numberOf: (inst: Kernel.Instance) => number | undefined
}

interface Starting {
  seq: number | undefined
}

const dispatched: MessageLog.Source = { _tag: "Dispatch" }

/** @internal */
export const make = (
  log: MessageLog.MessageLog,
  clock: Clock.Clock,
  session: string,
  app: string
): Recording => {
  const numbers = new WeakMap<Kernel.Instance, number>()
  const seqs = new WeakMap<Kernel.Instance, number>()
  // Pending render cause: positive seq for model/props and external deliveries,
  // negative for queries and bindings, zero for distinct weak origins. Seqs start
  // at 1; rendering restores positive seqs and omits zero from the log.
  const causes = new WeakMap<Kernel.Instance, number>()
  const outer: Array<number | Starting | undefined> = []
  let born = 0
  let seq = 0
  let origin: number | undefined
  let depth = 0
  let starting: Starting | undefined
  const number = (): number => {
    const next = ++seq
    const cause = origin
    if (starting !== undefined) {
      origin = cause ?? next
      starting.seq = origin
      starting = undefined
    }
    return next
  }
  const under = <A>(
    cause: number | undefined,
    f: () => A,
    start = false
  ): A => {
    const was = origin
    const wasStarting = starting
    origin = cause
    starting = start && cause === undefined && log.enabled
      ? { seq: undefined }
      : undefined
    depth++
    try {
      return f()
    } finally {
      depth--
      origin = was
      starting = wasStarting
    }
  }
  const step = <A>(f: () => A): A => depth > 0 ? f() : under(undefined, f, true)
  const stamp = (cause: number | undefined, next: number) => ({
    seq: next,
    ...(cause === undefined ? undefined : { causedBy: cause }),
    at: clock.currentTimeMillisUnsafe(),
    session
  })
  const sourceOf = (source: unknown): MessageLog.Source =>
    typeof source === "string"
      ? { _tag: "DomEvent", name: source }
      : source instanceof Kernel.Instance
      ? {
        _tag: source.closed ? "Failure" : "Emit",
        path: source.path,
        seq: seqs.get(source) ?? -1
      }
      : (source as MessageLog.Source | undefined) ?? dispatched
  const boundaryOf = (inst: Kernel.Instance): number | undefined => {
    for (
      let at: Kernel.Instance | undefined = inst;
      at !== undefined;
      at = at.parent
    ) {
      if (at.component.layer !== undefined && at.env === inst.env) {
        return numbers.get(at)
      }
    }
    return undefined
  }
  const inputChanged = (inst: Kernel.Instance, cause: number | undefined) => {
    // The first render emits no Render to consume a cause.
    if (cause === undefined || inst.rendered === undefined) return
    const was = causes.get(inst)
    if (was === undefined) causes.set(inst, -cause)
    else if (was < 0 && was !== -cause) causes.set(inst, 0)
  }
  const record: Kernel.Recorder = (inst, draft) => {
    switch (draft._tag) {
      case "Render": {
        outer.push(origin, starting)
        const stored = causes.get(inst)
        origin = stored ? Math.abs(stored) : undefined
        causes.delete(inst)
        starting = undefined
        depth++
        return
      }
      case "Rendered": {
        depth--
        starting = outer.pop() as Starting | undefined
        origin = outer.pop() as number | undefined
        return
      }
    }
    if (!log.enabled) return
    const cause = origin
    if (draft._tag === "SharedChanged" || draft._tag === "SharedReleased") {
      const providing = inst.providing as Providing
      const changed = draft._tag === "SharedChanged"
      if (!changed && providing.source === undefined) return
      const next = number()
      for (const reader of providing.readers) {
        if (reader.rendered !== undefined) causes.set(reader, next)
      }
      const key = (inst.component as unknown as { readonly definition: Component.SharedKey.Any }).definition
      log.record(
        {
          ...draft,
          ...stamp(cause, next),
          name: key.name,
          ...(changed ? { sharesSchema: key.sharesSchema } : undefined),
          // A source is identified by its first value, independent of component numbering.
          source: providing.source ??= next
        } as MessageLog.SharedChanged | MessageLog.SharedReleased
      )
      return next
    }
    const next = number()
    let instance = numbers.get(inst)
    if (instance === undefined) numbers.set(inst, instance = born++)
    const entry: Record<string, unknown> = {
      ...draft,
      ...stamp(cause, next),
      path: inst.path,
      instance,
      component: inst.component
    }
    if (draft._tag === "Update" || draft._tag === "Mounted") {
      const boundary = boundaryOf(inst)
      if (boundary !== undefined) entry.boundary = boundary
      const bound = boundOf(inst.component as never)
      if (bound !== undefined) entry.queries = inst.results ?? bound.empty
    }
    switch (draft._tag) {
      case "Update": {
        entry.source = sourceOf(draft.source)
        if (draft.viewTransition === undefined) delete entry.viewTransition
        entry.lists = draft.lists ?? []
        entry.sends = draft.sends ?? []
        if (inst.look !== undefined) {
          entry.shared = sharedRecord(inst.component as never, inst.look)
          const sources = (inst.reading as Reading | undefined)?.sources
          if (sources !== undefined) entry.sources = sources
        }
        if (
          (inst.component as unknown as Component.Any).definition.collects !==
            undefined
        ) {
          entry.collected = inst.providing!.collected
        }
        if (draft.model !== inst.model && origin !== undefined) {
          causes.set(inst, origin)
        }
        seqs.set(inst, next)
        break
      }
      case "SharedBound": {
        const reading = inst.reading as Reading
        const sources: Record<string, number> = {}
        for (const read of readsOf((inst.component as unknown as Component.Any).definition)) {
          const source = (reading.providers.get(read.key)?.providing as Providing | undefined)?.source
          if (source !== undefined) sources[read.name] = source
        }
        entry.sources = reading.sources = sources
        inputChanged(inst, origin)
        break
      }
      case "QueryChanged": {
        inputChanged(inst, origin)
        break
      }
      case "PropsChanged": {
        if (origin !== undefined && inst.rendered !== undefined) {
          causes.set(inst, origin)
        }
        break
      }
      case "Mounted": {
        seqs.set(inst, next)
        break
      }
      case "Failed": {
        if (draft.issued === undefined) delete entry.issued
        const update = draft.update as {
          readonly message: unknown
          readonly source: unknown
        } | undefined
        if (update === undefined) delete entry.update
        else {entry.update = {
            message: update.message,
            source: sourceOf(update.source)
          }}
        seqs.set(inst, next)
        break
      }
    }
    log.record(entry as unknown as MessageLog.Entry)
    return next
  }
  return {
    record,
    step,
    session: (f) => {
      if (!log.enabled) return under(undefined, f)
      const next = ++seq
      log.record(
        {
          _tag: "SessionStarted",
          app,
          ...stamp(undefined, next)
        } as MessageLog.Entry
      )
      return under(next, f)
    },
    follow: (late) => {
      const from = origin
      const opening = late ? starting : undefined
      return from === undefined && opening === undefined ? step : (f) => {
        const cause = from ?? opening!.seq
        return cause === undefined ? step(f) : under(cause, f)
      }
    },
    apart: (f) => {
      const was = depth
      const wasOrigin = origin
      const wasStarting = starting
      depth = 0
      origin = starting = undefined
      try {
        return f()
      } finally {
        depth = was
        origin = wasOrigin
        starting = wasStarting
      }
    },
    origin: () => origin,
    under: (cause, f) => under(cause, f),
    tree: (draft) => {
      if (!log.enabled) return
      const cause = origin
      log.record(
        { ...draft, ...stamp(cause, number()) } as unknown as MessageLog.Entry
      )
    },
    numberOf: (inst) => numbers.get(inst)
  }
}
