import * as MessageLog from "effect/ui/MessageLog"

type Entry = MessageLog.Entry | MessageLog.WireEntry
type Binding = {
  readonly seq: number
  readonly shared: unknown
  readonly sources: MessageLog.SharedBound["sources"]
}

// Resolve a reader on demand. Recording a source change, even on eviction,
// costs one map write regardless of the number of readers.
export class Shared {
  private readonly bindings: Map<number, Binding>
  private readonly changes: Map<number, Extract<Entry, { _tag: "SharedChanged" }>>

  constructor(base?: Shared) {
    this.bindings = new Map(base?.bindings)
    this.changes = new Map(base?.changes)
  }

  apply(entry: Entry) {
    switch (entry._tag) {
      case "SharedBound":
      case "Update":
        if (entry.sources !== undefined) {
          const { instance, seq, sources, shared } = entry
          this.bindings.set(instance, { seq, sources, shared })
        }
        break
      case "SharedChanged":
        this.changes.set(entry.instance, entry)
        break
      case "SharedReleased":
        this.changes.delete(entry.instance)
        break
      case "Unmounted":
        this.bindings.delete(entry.instance)
        break
    }
  }

  hasSource(instance: number): boolean {
    return this.changes.has(instance)
  }

  get(instance: number): unknown {
    const bound = this.bindings.get(instance)
    if (bound === undefined || MessageLog.isPlaceholder(bound.shared)) return bound?.shared
    const shared = { ...bound.shared as object } as Record<string, unknown>
    for (const [name, source] of Object.entries(bound.sources)) {
      const change = this.changes.get(source)
      if (change !== undefined && change.seq > bound.seq) shared[name] = change.value
    }
    return shared
  }
}
