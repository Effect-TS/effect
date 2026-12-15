import * as Effect from "../../Effect.ts"
import { identity } from "../../Function.ts"

interface Waiter {
  readonly pending: Set<number>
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
    for (const waiter of this.waiters) waiter.pending.clear()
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
    for (const waiter of this.waiters) waiter.pending.add(index)
    for (const waiter of this.waiters) waiter.drain()
  }

  awaitCount(count: number): Effect.Effect<void> {
    if (!Number.isSafeInteger(count) || count < 0) {
      return Effect.die(new RangeError("Expected a non-negative safe integer"))
    }
    return count === 0 ? Effect.void : Effect.asVoid(this.awaitRecord(identity, count - 1))
  }

  awaitRecord<B>(select: (entry: A) => B | undefined, from = 0): Effect.Effect<B> {
    return Effect.callback((resume) => {
      const { records, waiters } = this
      const pending = new Set<number>()
      let draining = false
      const waiter: Waiter = {
        pending,
        drain() {
          if (draining) return
          draining = true
          try {
            for (const index of pending) {
              pending.delete(index)
              if (index < from) continue
              const result = select(records[index])
              if (result === undefined) continue
              waiters.delete(waiter)
              resume(Effect.succeed(result))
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
      // Subscribe before replay. A run completing during replay needs another
      // check only if its index has already been visited.
      for (let i = from; i < records.length; i++) pending.add(i)
      waiters.add(waiter)
      waiter.drain()
      return Effect.sync(() => {
        waiters.delete(waiter)
      })
    })
  }
}
