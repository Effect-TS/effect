import * as MessageLog from "effect/ui/MessageLog"

type Entry = MessageLog.Entry | MessageLog.WireEntry

// Resolve a reader on demand. Recording a source change, even on eviction,
// costs one map write regardless of the number of readers.
export class Shared {
  private readonly bindings: Map<number, MessageLog.SharedBound["sources"]>
  private readonly values: Map<number, unknown>

  constructor(base?: Shared) {
    this.bindings = new Map(base?.bindings)
    this.values = new Map(base?.values)
  }

  apply(entry: Entry) {
    switch (entry._tag) {
      case "SharedBound":
        this.bindings.set(entry.instance, entry.sources)
        break
      case "Update":
        if (entry.sources !== undefined) {
          this.bindings.set(entry.instance, entry.sources)
          // A partial log may start with an Update. Only external reads belong here.
          const shared = entry.shared
          if (typeof shared === "object" && shared !== null && !MessageLog.isPlaceholder(shared)) {
            for (const [name, source] of Object.entries(entry.sources)) {
              this.values.set(source, (shared as Record<string, unknown>)[name])
            }
          }
        }
        break
      case "SharedChanged":
        this.values.set(entry.source, entry.value)
        break
      case "SharedReleased":
        this.values.delete(entry.source)
        break
      case "Unmounted":
        this.bindings.delete(entry.instance)
        break
    }
  }

  get(instance: number): unknown {
    const sources = this.bindings.get(instance)
    return sources === undefined ? undefined : this.resolve(sources)
  }

  resolve(sources: MessageLog.SharedBound["sources"], changes?: ReadonlyMap<number, unknown>) {
    const shared: Record<string, unknown> = {}
    for (const [name, source] of Object.entries(sources)) {
      const values = changes?.has(source) ? changes : this.values
      if (values.has(source)) shared[name] = values.get(source)
    }
    return shared
  }
}
