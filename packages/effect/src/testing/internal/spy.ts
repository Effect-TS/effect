import * as Effect from "../../Effect.ts"
import { identity } from "../../Function.ts"

interface Waiter {
  readonly enqueue: (index: number) => void
  readonly clear: () => void
  readonly drain: () => void
}

/**
 * A live history of distinct records with interruptible waits for changes.
 *
 * @internal
 */
export class History<A extends object> {
  private readonly records: Array<A> = []
  private readonly waiters = new Set<Waiter>()

  get entries(): ReadonlyArray<A> {
    return this.records
  }

  clear(): void {
    this.records.length = 0
    for (const waiter of this.waiters) waiter.clear()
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
    // Enqueue for everyone before any predicate can cause a nested call.
    for (const waiter of this.waiters) waiter.enqueue(index)
    for (const waiter of this.waiters) waiter.drain()
  }

  awaitCount(count: number): Effect.Effect<void> {
    if (!Number.isSafeInteger(count) || count < 0) {
      return Effect.die(new RangeError("Expected a non-negative safe integer"))
    }
    return count <= this.records.length ? Effect.void : Effect.asVoid(this.awaitRecord(identity, () => true, count - 1))
  }

  awaitRecord<B>(select: (entry: A) => B | undefined, matches: (value: B) => boolean, from = 0): Effect.Effect<B> {
    return Effect.callback((resume) => {
      const { records, waiters } = this
      const pending = new Map<number, B>()
      let draining = false
      const waiter: Waiter = {
        enqueue(index) {
          if (index < from) return
          const value = select(records[index])
          if (value !== undefined) pending.set(index, value)
        },
        clear: () => pending.clear(),
        drain() {
          if (draining) return
          draining = true
          try {
            for (const [index, value] of pending) {
              pending.delete(index)
              if (!matches(value)) continue
              waiters.delete(waiter)
              resume(Effect.succeed(value))
              return
            }
          } catch (error) {
            waiters.delete(waiter)
            resume(Effect.die(error))
          } finally {
            draining = false
          }
        }
      }
      // Snapshot eligible records before running predicates. Exits delivered
      // during replay must follow every exit already available.
      for (let i = from; i < records.length; i++) waiter.enqueue(i)
      waiters.add(waiter)
      waiter.drain()
      return Effect.sync(() => {
        pending.clear()
        waiters.delete(waiter)
      })
    })
  }
}
