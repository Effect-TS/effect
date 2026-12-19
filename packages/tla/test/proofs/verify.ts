import { check, compile } from "tla"
import { effectSources, type Mutation } from "./sources.ts"

export interface Proof {
  readonly driver: string
  readonly modules?: Readonly<Record<string, string>>
  readonly assumptions?: Readonly<Record<string, string>>
  readonly invariants: readonly [string, ...Array<string>]
  readonly witnesses: ReadonlyArray<ReadonlyArray<string>>
}

export const verify = async (problem: Proof, mutation?: Mutation) => {
  const files = effectSources(
    problem.modules ? { ...problem.modules, ...problem.assumptions } : problem.assumptions,
    mutation
  )
  // Follow action labels from initial states using TLA-ts fingerprints.
  const roots = new Set<bigint>()
  const edges = new Map<bigint, Array<{ label: string; to: bigint }>>()
  const outgoing = (id: bigint) => {
    let steps = edges.get(id)
    if (!steps) {
      steps = []
      edges.set(id, steps)
    }
    return steps
  }
  const spec = await compile({ source: problem.driver, fileName: "driver.ts", files })
  // The pinned compiler exposes these diagnostics at runtime only.
  const info = spec as typeof spec & { notes: Array<string>; exportCounts?: { called: number; functions: number } }
  const counts = info.exportCounts
  const rules = new Set([...spec.config.matchAll(/^INVARIANT (\S+)$/gm)].map((m) => m[1]))
  if (
    !counts || !counts.called || counts.called !== counts.functions || info.notes.length ||
    !problem.invariants.length || problem.invariants.some((name) => !rules.has(name))
  ) {
    throw new Error("Incomplete compilation or missing invariant " + info.notes.join("\n"))
  }
  const messages: Array<string> = []
  const result = await check({
    ...spec,
    workers: 1,
    stateGraph: {
      addInitialState(state) {
        roots.add(state.fingerprint)
        outgoing(state.fingerprint)
      },
      addStep(from, to, action) {
        if (!action) throw new Error("Missing action label")
        outgoing(from.fingerprint).push({ label: action.signature, to: to.fingerprint })
        outgoing(to.fingerprint)
      }
    },
    onPrint: (message) => messages.push(String(message))
  })
  const trace = result.violation?.trace ?? result.failure?.trace
  const missing = problem.witnesses.filter((path) => {
    let frontier = roots
    for (const label of path) {
      const next = new Set<bigint>()
      for (const state of frontier) {
        for (const step of outgoing(state)) if (step.label === label) next.add(step.to)
      }
      frontier = next
    }
    return !frontier.size
  })
  const assumptions = Object.keys(problem.assumptions ?? {})
  const report = {
    assumptions,
    histories: problem.witnesses.length,
    states: result.distinctStates,
    depth: result.depth,
    missing,
    messages,
    reason: result.failure?.message ?? result.violation?.name ?? result.status,
    trace: trace?.slice(1).map((t) => t.label?.split(" line ")[0])
  }
  if (result.status === "invariant-violation") return { ...report, status: "failed" }
  if (
    result.status !== "success" || result.queuedStates || !result.initialStates?.distinct ||
    edges.size !== result.distinctStates || messages.length || !problem.witnesses.length ||
    problem.witnesses.some((path) => !path.length) || missing.length
  ) {
    throw new Error("Incomplete proof " + JSON.stringify(report))
  }
  // Each driver has a finite event budget. Check both directions so an
  // unexpected branch, cycle or transition after a terminal path also fails.
  const checkPaths = (state: bigint, paths: ReadonlyArray<ReadonlyArray<string>>, prefix: Array<string>) => {
    const steps = outgoing(state).filter((step) => step.to !== state)
    const allowed = new Set(paths.filter((path) => path.length > prefix.length).map((path) => path[prefix.length]))
    if (paths.some((path) => path.length === prefix.length) && steps.length) {
      throw new Error("Nonterminal witness " + prefix.join(" "))
    }
    for (const step of steps) {
      if (!allowed.has(step.label)) throw new Error("Unexpected transition " + [...prefix, step.label].join(" "))
      checkPaths(step.to, paths.filter((path) => path[prefix.length] === step.label), [...prefix, step.label])
    }
    for (const label of allowed) {
      if (!steps.some((step) => step.label === label)) {
        throw new Error("Missing transition " + [...prefix, label].join(" "))
      }
    }
  }
  for (const state of roots) checkPaths(state, problem.witnesses, [])
  return { ...report, status: assumptions.length ? "conditional" : "checked" }
}
