import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import type * as MessageLog from "effect/ui/MessageLog"
import type * as Inspector from "../Inspector.ts"
import type * as Control from "./control.ts"
import type * as History from "./history.ts"
import * as Remote from "./remote.ts"

export const bridgeKey: symbol = Symbol.for("effect/ui/devtools/bridge")

export interface BridgeOptions {
  readonly dispatch?: boolean | undefined
}

export interface BridgeInstance {
  readonly instance: number
  readonly path: string
  readonly component: string
  readonly parent: number | null
  readonly mounted: boolean
  readonly model: Schema.Json | null
  readonly props: Schema.Json | null
  readonly queries: Schema.Json | null
  readonly waiting: number
  readonly running: number
  readonly ended: ReadonlyArray<{
    readonly reason: Inspector.Reason
    readonly count: number
  }>
}

export interface BridgeFailure {
  readonly seq: number
  readonly kind: "Failed" | "LayerFailed" | "CommandDropped"
  readonly path: string
  readonly component: string
  readonly in: string | null
  readonly message: string
}

export interface BridgeSnapshot {
  readonly session: string | null
  readonly instances: ReadonlyArray<BridgeInstance>
  readonly pending: ReadonlyArray<Inspector.Record>
  readonly failures: ReadonlyArray<BridgeFailure>
  readonly lastSeq: number
  readonly entryCount: number
}

export interface Bridge {
  readonly sessions: () => ReadonlyArray<string>
  readonly snapshot: (session?: string) => BridgeSnapshot
  readonly instances: (session?: string) => ReadonlyArray<BridgeInstance>
  readonly model: (path: string, session?: string) => Schema.Json | undefined
  readonly entries: (options?: {
    readonly session?: string | undefined
    readonly afterSeq?: number | undefined
  }) => ReadonlyArray<MessageLog.WireEntry>
  readonly failures: (session?: string) => ReadonlyArray<BridgeFailure>
  readonly pending: (session?: string) => ReadonlyArray<Inspector.Record>
  readonly dispatch?:
    | ((
      instance: number,
      message: unknown,
      session?: string
    ) => Promise<Control.Outcome>)
    | undefined
}

export const readBridge = (target: object = globalThis): Bridge | undefined => {
  const value = (target as Record<symbol, unknown>)[bridgeKey]
  return typeof value === "object" && value !== null
    ? value as Bridge
    : undefined
}

const failureOf = (entry: MessageLog.WireEntry): BridgeFailure | undefined => {
  switch (entry._tag) {
    case "Failed":
      return {
        seq: entry.seq,
        kind: "Failed",
        path: entry.path,
        component: entry.component,
        in: entry.in,
        message: entry.cause.pretty
      }
    case "LayerFailed":
      return {
        seq: entry.seq,
        kind: "LayerFailed",
        path: entry.path,
        component: entry.component,
        in: "layer",
        message: entry.cause.pretty
      }
    case "CommandDropped":
      return {
        seq: entry.seq,
        kind: "CommandDropped",
        path: entry.path,
        component: entry.component,
        in: "command",
        message: "command " + entry.name + " dropped"
      }
    default:
      return undefined
  }
}

export const make = (options: {
  readonly inspector: Inspector.Inspector
  readonly wireHistory: History.History
  readonly controller: Omit<Remote.Controller, "changes">
  readonly dispatch: boolean
}): Bridge => {
  const { controller, inspector, wireHistory } = options

  const pickSession = (id?: string): Inspector.Session | undefined => {
    const all = inspector.sessions()
    if (id !== undefined) return all.find((session) => session.id === id)
    return all.length > 0 ? all[all.length - 1] : undefined
  }

  const instancesOf = (session: Inspector.Session): ReadonlyArray<BridgeInstance> => {
    const latestSeq = wireHistory.latest(session.id)
    return session.instances().map((inst) => {
      const summary = session.summary(inst.instance)
      const held = latestSeq !== undefined
        ? wireHistory.instanceAt(session.id, latestSeq, inst.instance)
        : undefined
      const state = typeof held === "object" && held !== null ? held : undefined
      return {
        instance: inst.instance,
        path: inst.path,
        component: inst.component,
        parent: summary?.parent ?? null,
        mounted: inst.unmounted === undefined,
        model: (state?.model as Schema.Json | undefined) ?? null,
        props: (state?.props as Schema.Json | undefined) ?? null,
        queries: (state?.queries as Schema.Json | undefined) ?? null,
        waiting: summary?.waiting ?? 0,
        running: summary?.running ?? 0,
        ended: summary?.ended.map((item) => ({
          reason: item.reason,
          count: item.count
        })) ?? []
      }
    })
  }

  const failuresOf = (session: Inspector.Session): ReadonlyArray<BridgeFailure> => {
    const out: Array<BridgeFailure> = []
    for (const entry of session.entries()) {
      const failure = failureOf(entry)
      if (failure !== undefined) out.push(failure)
    }
    return out
  }

  const pendingOf = (session: Inspector.Session): ReadonlyArray<Inspector.Record> =>
    session.records().filter((record) => record.end === undefined)

  const sessions = (): ReadonlyArray<string> => inspector.sessions().map((session) => session.id)

  const instances = (sessionId?: string): ReadonlyArray<BridgeInstance> => {
    const session = pickSession(sessionId)
    return session === undefined ? [] : instancesOf(session)
  }

  const model = (path: string, sessionId?: string): Schema.Json | undefined => {
    const list = instances(sessionId)
    for (let i = list.length - 1; i >= 0; i--) {
      const inst = list[i]!
      if (inst.path === path && inst.mounted) {
        return inst.model ?? undefined
      }
    }
    return undefined
  }

  const entries = (opts?: {
    readonly session?: string | undefined
    readonly afterSeq?: number | undefined
  }): ReadonlyArray<MessageLog.WireEntry> => {
    const session = pickSession(opts?.session)
    if (session === undefined) return []
    const all = session.entries()
    const afterSeq = opts?.afterSeq
    return afterSeq === undefined
      ? [...all]
      : all.filter((entry) => entry.seq > afterSeq)
  }

  const failures = (sessionId?: string): ReadonlyArray<BridgeFailure> => {
    const session = pickSession(sessionId)
    return session === undefined ? [] : failuresOf(session)
  }

  const pending = (sessionId?: string): ReadonlyArray<Inspector.Record> => {
    const session = pickSession(sessionId)
    return session === undefined ? [] : pendingOf(session)
  }

  const snapshot = (sessionId?: string): BridgeSnapshot => {
    const session = pickSession(sessionId)
    if (session === undefined) {
      return {
        session: null,
        instances: [],
        pending: [],
        failures: [],
        lastSeq: 0,
        entryCount: 0
      }
    }
    const all = session.entries()
    const lastEntry = all.length > 0 ? all[all.length - 1] : undefined
    return {
      session: session.id,
      instances: instancesOf(session),
      pending: pendingOf(session),
      failures: failuresOf(session),
      lastSeq: lastEntry?.seq ?? wireHistory.latest(session.id) ?? 0,
      entryCount: all.length
    }
  }

  if (!options.dispatch) {
    return {
      sessions,
      snapshot,
      instances,
      model,
      entries,
      failures,
      pending
    }
  }

  const handle = Remote.makeHandler(controller)
  const dispatch = (
    instance: number,
    message: unknown,
    sessionId?: string
  ): Promise<Control.Outcome> => {
    const session = pickSession(sessionId)
    if (session === undefined) {
      return Promise.reject(new Error("No active DevTools session."))
    }
    return Effect.runPromise(
      handle({
        _tag: "Dispatch",
        session: session.id,
        instance,
        messages: [message as Schema.Json],
        within: 8_000
      }).pipe(
        Effect.map((result) => {
          const outcomes = (result as { readonly outcomes: ReadonlyArray<Control.Outcome> }).outcomes
          return outcomes[0] ?? { _tag: "Unknown" as const }
        }),
        Effect.mapError((error) => new Error(error))
      )
    )
  }

  return {
    sessions,
    snapshot,
    instances,
    model,
    entries,
    failures,
    pending,
    dispatch
  }
}

export const register = (
  bridge: Bridge,
  view: (Window & typeof globalThis) | null
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function*() {
    const targets: Array<Record<symbol, unknown>> = [
      globalThis as unknown as Record<symbol, unknown>
    ]
    if (view !== null && view !== globalThis) {
      targets.push(view as unknown as Record<symbol, unknown>)
    }
    for (const target of targets) {
      target[bridgeKey] = bridge
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const target of targets) {
          if (target[bridgeKey] === bridge) {
            delete target[bridgeKey]
          }
        }
      })
    )
  })
