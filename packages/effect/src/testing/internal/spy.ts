import * as Effect from "../../Effect.ts"
import { identity } from "../../Function.ts"

type Listener = (index: number) => void

/**
 * A live history of distinct records with interruptible waits for changes.
 *
 * @internal
 */
export class History<A extends object> {
  private readonly records: Array<A> = []
  private readonly listeners = new Set<Listener>()
  private readonly queue: Array<{ readonly index: number; readonly listeners: Array<Listener> }> = []

  get entries(): ReadonlyArray<A> {
    return this.records
  }

  clear(): void {
    this.records.length = 0
    this.queue.length = 0
  }

  append(entry: A): void {
    this.notify(this.records.push(entry) - 1)
  }

  // Keep a constant-time completion check even if clear reuses the index.
  start(entry: A): () => void {
    const index = this.records.length
    this.append(entry)
    return () => {
      if (this.records[index] === entry) this.notify(index)
    }
  }

  private notify(index: number): void {
    const { listeners, queue } = this
    if (listeners.size === 0) return
    // A waiter added during delivery already sees queued records during replay.
    // Deliver nested calls after the current one, skipping waiters that have left.
    queue.push({ index, listeners: Array.from(listeners) })
    if (queue.length > 1) return
    for (const event of queue) {
      for (const listener of event.listeners) {
        if (listeners.has(listener)) listener(event.index)
        if (queue.length === 0) return
      }
    }
    queue.length = 0
  }

  awaitCount(count: number): Effect.Effect<void> {
    if (!Number.isSafeInteger(count) || count < 0) {
      return Effect.die(new RangeError("Expected a non-negative safe integer"))
    }
    return count === 0 ? Effect.void : Effect.asVoid(this.awaitRecord(identity, count - 1))
  }

  awaitRecord<B>(select: (entry: A) => B | undefined, from = 0): Effect.Effect<B> {
    return Effect.callback((resume) => {
      const { records, listeners } = this
      const check = (index: number) => {
        if (index < from) return false
        try {
          const result = select(records[index])
          if (result === undefined) return false
          listeners.delete(check)
          resume(Effect.succeed(result))
        } catch (error) {
          listeners.delete(check)
          resume(Effect.die(error))
        }
        return true
      }
      for (let i = from; i < records.length;) {
        const entry = records[i]
        if (check(i)) return
        // The predicate may have cleared the history and made new calls.
        i = records[i] === entry ? i + 1 : from
      }
      listeners.add(check)
      return Effect.sync(() => {
        listeners.delete(check)
      })
    })
  }
}
