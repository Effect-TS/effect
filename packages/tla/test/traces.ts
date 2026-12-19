import { type CheckOptions, formatValue } from "tla"

type Listener = NonNullable<CheckOptions["stateGraph"]>
type State = Parameters<Listener["addInitialState"]>[0]
type Action = Parameters<Listener["addStep"]>[2]

interface Vertex {
  index: number
  observation: string
  transitions: Array<{ action: string; destination: Vertex }>
}

// Keep checker states distinct even when the driver exposes the same values.
export class TraceIndex implements Listener {
  private readonly vertices = new Map<bigint, Vertex>()
  private readonly roots = new Set<Vertex>()

  get size() {
    return this.vertices.size
  }

  private vertex(state: State): Vertex {
    const existing = this.vertices.get(state.fingerprint)
    if (existing) return existing
    const fields = Object.entries(state.getAlias() ?? {})
    if (!fields.length) throw new Error("Missing observable driver state")
    const vertex: Vertex = {
      index: this.size,
      observation: JSON.stringify(
        Object.fromEntries(
          fields.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => [key, formatValue(value)])
        )
      ),
      transitions: []
    }
    this.vertices.set(state.fingerprint, vertex)
    return vertex
  }

  addInitialState(state: State) {
    this.roots.add(this.vertex(state))
  }

  addStep(from: State, to: State, action: Action) {
    if (!action) throw new Error("Missing action label")
    this.vertex(from).transitions.push({ action: action.signature, destination: this.vertex(to) })
  }

  reaches(path: ReadonlyArray<string>): boolean {
    let frontier = this.roots
    for (const action of path) {
      frontier = advance(frontier, action, false)
      if (!frontier.size) return false
    }
    return frontier.size > 0
  }

  // Track the contract states compatible with the entire concrete history.
  // Revisiting a vertex with a different set of candidates requires another check.
  compare(contract: TraceIndex, stutters: ReadonlySet<string>) {
    const visited = new Map<Vertex, Set<string>>()
    const work = Array.from(this.roots, (vertex) => ({ vertex, candidates: contract.roots, trace: Array<string>() }))
    for (const { vertex, candidates, trace } of work) {
      const compatible = Array.from(candidates).filter((v) => v.observation === vertex.observation)
      if (compatible.length === 0) return { trace, observation: vertex.observation }
      const signature = compatible.map((v) => v.index).sort((a, b) => a - b).join(",")
      const histories = visited.get(vertex) ?? new Set<string>()
      if (histories.has(signature)) continue
      histories.add(signature)
      visited.set(vertex, histories)
      for (const { action, destination } of vertex.transitions) {
        work.push({
          vertex: destination,
          candidates: advance(compatible, action, stutters.has(action)),
          trace: trace.concat(action)
        })
      }
    }
  }
}

function advance(vertices: Iterable<Vertex>, action: string, stutter: boolean) {
  const next = new Set<Vertex>()
  for (const vertex of vertices) {
    if (stutter) next.add(vertex)
    for (const edge of vertex.transitions) {
      if (edge.action === action) next.add(edge.destination)
    }
  }
  return next
}
