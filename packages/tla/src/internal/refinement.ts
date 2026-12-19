// Fork of prepareTsRefinement in aidenybai/tla-ts 9f854231 (see LICENSE.tla-ts for additional restrictions).
// Keep fingerprints separate even when the observable records coincide.
import { createHash } from "node:crypto"
import { type CheckOptions, formatValue } from "tla"

export const hashParts = (parts: ReadonlyArray<string>): string => {
  const hash = createHash("sha256")
  for (const part of parts) {
    hash.update(String(part.length))
    hash.update(":")
    hash.update(part)
  }
  return hash.digest("hex")
}

type StateGraph = NonNullable<CheckOptions["stateGraph"]>
type GraphState = Parameters<StateGraph["addInitialState"]>[0]

export interface Graph {
  readonly stateByFp: Map<bigint, string>
  readonly initialStates: Set<bigint>
  readonly edges: Map<bigint, Map<string, Set<bigint>>>
  readonly stateGraph: StateGraph
}
export const createGraph = (): Graph => {
  const stateByFp = new Map<bigint, string>()
  const initialStates = new Set<bigint>()
  const edges = new Map<bigint, Map<string, Set<bigint>>>()
  const recordState = (state: GraphState) => {
    const id = state.fingerprint
    if (!stateByFp.has(id)) {
      const record = state.getAlias()
      if (!record || !Object.keys(record).length) throw new Error("Missing observable driver state")
      stateByFp.set(id, JSON.stringify(Object.keys(record).sort().map((key) => [key, formatValue(record[key])])))
      edges.set(id, new Map())
    }
    return id
  }
  const stateGraph: StateGraph = {
    addInitialState(state) {
      initialStates.add(recordState(state))
    },
    addStep(state, successor, action) {
      const from = recordState(state)
      const to = recordState(successor)
      if (!action) throw new Error("Missing action label")
      const outgoing = edges.get(from)!
      let targets = outgoing.get(action.signature)
      if (!targets) {
        targets = new Set()
        outgoing.set(action.signature, targets)
      }
      targets.add(to)
    }
  }
  return { stateByFp, initialStates, edges, stateGraph }
}

// Each concrete prefix carries all contract states that can still explain its history.
export const mismatch = (concrete: Graph, contract: Graph, hidden: ReadonlySet<string>) => {
  const queue = [...concrete.initialStates].map((id) => ({
    id,
    possible: contract.initialStates,
    trace: [] as Array<string>
  }))
  const seen = new Set<string>()
  for (const { id, possible, trace } of queue) {
    const observation = concrete.stateByFp.get(id)
    const matches = [...possible].filter((other) => contract.stateByFp.get(other) === observation).sort()
    if (!matches.length) return { trace, observation }
    const key = id + "/" + matches.join(",")
    if (seen.has(key)) continue
    seen.add(key)
    for (const [label, targets] of concrete.edges.get(id)!) {
      const next = new Set<bigint>()
      for (const match of matches) {
        if (hidden.has(label)) next.add(match)
        for (const target of contract.edges.get(match)!.get(label) ?? []) next.add(target)
      }
      for (const target of targets) queue.push({ id: target, possible: next, trace: [...trace, label] })
    }
  }
}
