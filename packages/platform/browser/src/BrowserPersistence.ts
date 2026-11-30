/**
 * IndexedDB-backed persistence layers for browser Effect programs.
 *
 * This module provides a low-level `BackingPersistence` layer and a higher-level
 * `Persistence` layer that store object values in IndexedDB. Values are stored
 * by persistence store id and key, and reads check TTL expiration before
 * returning stored data. The database name can be customized and defaults to
 * `"effect_persistence"`.
 *
 * @stability unstable
 * @since 4.0.0
 */
import type * as Arr from "effect/Array"
import * as Clock from "effect/Clock"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Persistence from "effect/persistence/Persistence"

/**
 * Creates a `BackingPersistence` layer backed by IndexedDB, optionally using the provided database name.
 *
 * **When to use**
 *
 * Use when composing persistence manually and the lower-level
 * `BackingPersistence` service should be backed by browser IndexedDB.
 *
 * **Details**
 *
 * The database name defaults to `"effect_persistence"`. Entries are stored by
 * persistence store id and key in a shared object store, and TTL expiration is
 * checked when values are read.
 *
 * **Gotchas**
 *
 * Layer acquisition reports `PersistenceError` if IndexedDB cannot be opened.
 * Acquisition can be interrupted while waiting for an open request.
 * Connections close on `versionchange` so other tabs can upgrade or delete the
 * database. Store operations report `PersistenceError` for IndexedDB request,
 * transaction, quota, and structured-clone failures.
 *
 * @see {@link layerIndexedDb} for providing the higher-level `Persistence` service
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerBackingIndexedDb = (options?: {
  readonly database?: string | undefined
}): Layer.Layer<Persistence.BackingPersistence, Persistence.PersistenceError> =>
  Layer.effect(Persistence.BackingPersistence)(Effect.gen(function*() {
    const db = yield* Effect.acquireRelease(
      openDatabase(options?.database ?? defaultDatabase),
      (db) => Effect.sync(() => db.close()),
      { interruptible: true }
    )

    return Persistence.BackingPersistence.of({
      make: Effect.fnUntraced(function*(storeId) {
        const clock = yield* Clock.Clock
        return {
          get: (key) => get(db, clock, storeId, key),
          getMany: (keys) => getMany(db, clock, storeId, keys),
          set: (key, value, ttl) => set(db, clock, storeId, key, value, ttl),
          setMany: (entries) => setMany(db, clock, storeId, entries),
          remove: (key) => remove(db, storeId, key),
          clear: clear(db, storeId)
        }
      })
    })
  }))

const defaultDatabase = "effect_persistence"
const databaseVersion = 1
const entriesStoreName = "entries"
const storeIdIndexName = "storeId"

/**
 * Creates a `Persistence` layer backed by IndexedDB, optionally using the provided database name.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerIndexedDb = (options?: {
  readonly database?: string | undefined
}): Layer.Layer<Persistence.Persistence, Persistence.PersistenceError> =>
  Persistence.layer.pipe(
    Layer.provide(layerBackingIndexedDb(options))
  )

const openDatabase = (database: string): Effect.Effect<IDBDatabase, Persistence.PersistenceError> =>
  Effect.callback((resume) => {
    let abandoned = false
    const fail = (cause: unknown, message = "Failed to open backing store database") => {
      if (abandoned) return
      abandoned = true
      resume(Effect.fail(new Persistence.PersistenceError({ message, cause })))
    }

    let request: IDBOpenDBRequest
    try {
      request = globalThis.indexedDB.open(database, databaseVersion)
    } catch (cause) {
      fail(cause)
      return
    }

    request.onblocked = (event) => fail(event, "Opening the backing store database was blocked")
    request.onerror = () => fail(request.error)
    request.onupgradeneeded = () => {
      const transaction = request.transaction
      if (abandoned) {
        if (transaction !== null) abortTransaction(transaction)
        return
      }

      try {
        const db = request.result
        const entries = db.objectStoreNames.contains(entriesStoreName)
          ? transaction?.objectStore(entriesStoreName)
          : db.createObjectStore(entriesStoreName, { keyPath: ["storeId", "id"] })
        if (entries && !entries.indexNames.contains(storeIdIndexName)) {
          entries.createIndex(storeIdIndexName, storeIdIndexName, { unique: false })
        }
      } catch (cause) {
        if (transaction !== null) abortTransaction(transaction)
        fail(cause)
      }
    }
    request.onsuccess = () => {
      const db = request.result
      if (abandoned) {
        db.close()
        return
      }
      db.addEventListener("versionchange", () => db.close())
      resume(Effect.succeed(db))
    }

    return Effect.sync(() => {
      abandoned = true
    })
  })

interface EntryRow {
  readonly storeId: string
  readonly id: string
  readonly value: object
  readonly expires: number | null
}

const isExpired = (row: EntryRow, now: number): boolean => row.expires !== null && row.expires <= now

const get = (
  db: IDBDatabase,
  clock: Clock.Clock,
  storeId: string,
  key: string
): Effect.Effect<object | undefined, Persistence.PersistenceError> =>
  withEntriesTransaction<object | undefined>(
    db,
    "readwrite",
    `Failed to get key ${key} from backing store`,
    (
      entries,
      setResult,
      fail
    ) => {
      const now = clock.currentTimeMillisUnsafe()
      const id: [string, string] = [storeId, key]
      const request = entries.get(id)
      request.onerror = () => fail(request.error)
      request.onsuccess = () => {
        const row = request.result as EntryRow | undefined
        if (!row || !isExpired(row, now)) {
          setResult(row?.value)
          return
        }

        const deleteRequest = entries.delete(id)
        deleteRequest.onerror = () => fail(deleteRequest.error)
        deleteRequest.onsuccess = () => setResult(undefined)
      }
    }
  )

const getMany = (
  db: IDBDatabase,
  clock: Clock.Clock,
  storeId: string,
  keys: Arr.NonEmptyArray<string>
): Effect.Effect<Arr.NonEmptyArray<object | undefined>, Persistence.PersistenceError> =>
  withEntriesTransaction(
    db,
    "readwrite",
    "Failed to getMany from backing store",
    (entries, setResult, fail) => {
      const now = clock.currentTimeMillisUnsafe()
      const results = new Array<object | undefined>(keys.length)
      setResult(results as any)

      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const keyPath = [storeId, key]
        const request = entries.get(keyPath)
        request.onerror = () => fail(request.error)
        request.onsuccess = () => {
          const row = request.result as EntryRow | undefined
          if (!row) return
          else if (!isExpired(row, now)) {
            results[i] = row.value
            return
          }
          const deleteRequest = entries.delete(keyPath)
          deleteRequest.onerror = () => fail(deleteRequest.error)
        }
      }
    }
  )

const set = (
  db: IDBDatabase,
  clock: Clock.Clock,
  storeId: string,
  key: string,
  value: object,
  ttl: Duration.Duration | undefined
): Effect.Effect<void, Persistence.PersistenceError> =>
  withEntriesTransaction(
    db,
    "readwrite",
    `Failed to set key ${key} in backing store`,
    (entries, setResult, fail) => {
      const request = entries.put(
        {
          storeId,
          id: key,
          value,
          expires: Persistence.unsafeTtlToExpires(clock, ttl)
        } satisfies EntryRow
      )
      request.onerror = () => fail(request.error)
      request.onsuccess = () => setResult(undefined)
    }
  )

const setMany = (
  db: IDBDatabase,
  clock: Clock.Clock,
  storeId: string,
  entries: Arr.NonEmptyArray<readonly [key: string, value: object, ttl: Duration.Duration | undefined]>
): Effect.Effect<void, Persistence.PersistenceError> =>
  withEntriesTransaction(
    db,
    "readwrite",
    "Failed to setMany in backing store",
    (store, setResult, fail) => {
      for (const [key, value, ttl] of entries) {
        const request = store.put(
          {
            storeId,
            id: key,
            value,
            expires: Persistence.unsafeTtlToExpires(clock, ttl)
          } satisfies EntryRow
        )
        request.onerror = () => fail(request.error)
        request.onsuccess = () => setResult(undefined)
      }
    }
  )

const remove = (
  db: IDBDatabase,
  storeId: string,
  key: string
): Effect.Effect<void, Persistence.PersistenceError> =>
  withEntriesTransaction(
    db,
    "readwrite",
    `Failed to remove key ${key} from backing store`,
    (entries, setResult, fail) => {
      const request = entries.delete([storeId, key])
      request.onerror = () => fail(request.error)
      request.onsuccess = () => setResult(undefined)
    }
  )

const clear = (db: IDBDatabase, storeId: string): Effect.Effect<void, Persistence.PersistenceError> =>
  withEntriesTransaction(db, "readwrite", "Failed to clear backing store", (entries, setResult, fail) => {
    const index = entries.index(storeIdIndexName)
    const cursorRequest = index.openCursor(storeId)
    cursorRequest.onerror = () => fail(cursorRequest.error)
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result
      if (!cursor) {
        setResult(undefined)
        return
      }
      const deleteRequest = cursor.delete()
      deleteRequest.onerror = () => fail(deleteRequest.error)
      deleteRequest.onsuccess = () => cursor.continue()
    }
  })

const abortTransaction = (transaction: IDBTransaction): void => {
  try {
    transaction.abort()
  } catch {
    // The transaction may have already committed or aborted.
  }
}

const withEntriesTransaction = <A>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  message: string,
  run: (
    entries: IDBObjectStore,
    onResult: (result: A) => void,
    fail: (cause: unknown) => void
  ) => void
): Effect.Effect<A, Persistence.PersistenceError> =>
  Effect.callback<A, Persistence.PersistenceError>((resume) => {
    let result: A | undefined
    let setResult = false
    let done = false

    const fail = (cause: unknown) => {
      if (done) return
      done = true
      resume(Effect.fail(new Persistence.PersistenceError({ message, cause })))
    }

    let tx: IDBTransaction
    try {
      tx = db.transaction(entriesStoreName, mode)
    } catch (cause) {
      fail(cause)
      return
    }

    tx.oncomplete = () => {
      if (done) return
      done = true
      if (setResult) resume(Effect.succeed(result!))
    }
    tx.onerror = () => fail(tx.error)
    tx.onabort = () => fail(tx.error)

    try {
      run(tx.objectStore(entriesStoreName), (next) => {
        setResult = true
        result = next
      }, fail)
    } catch (cause) {
      abortTransaction(tx)
      fail(cause)
    }

    return Effect.sync(() => {
      if (done) return
      done = true
      abortTransaction(tx)
    })
  })
