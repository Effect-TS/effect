import * as BrowserPersistence from "@effect/platform-browser/BrowserPersistence"
import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import * as Persistence from "effect/persistence/Persistence"
import { TestClock } from "effect/testing"
import { indexedDB as fakeIndexedDb } from "fake-indexeddb"

const defaultDatabase = "effect_persistence"
const customDatabase = "effect_persistence_custom"

interface EntryRow {
  readonly storeId: string
  readonly id: string
  readonly value: object
  readonly expires: number | null
}

let previousIndexedDb: unknown

beforeEach(() => {
  previousIndexedDb = Reflect.get(globalThis, "indexedDB")
  Reflect.set(globalThis, "indexedDB", fakeIndexedDb)
})

afterEach(() => {
  fakeIndexedDb.deleteDatabase(defaultDatabase)
  fakeIndexedDb.deleteDatabase(customDatabase)
  if (previousIndexedDb === undefined) {
    Reflect.deleteProperty(globalThis, "indexedDB")
    return
  }
  Reflect.set(globalThis, "indexedDB", previousIndexedDb)
})

describe("BrowserPersistence", { concurrent: false }, () => {
  it.effect("set + get", () =>
    Effect.gen(function*() {
      const backing = yield* Persistence.BackingPersistence
      const store = yield* backing.make("users")

      yield* store.set("key1", { name: "Alice" }, undefined)

      const value = yield* store.get("key1")
      assert.deepStrictEqual(value, { name: "Alice" })
    }).pipe(
      Effect.provide(BrowserPersistence.layerBackingIndexedDb())
    ))

  it.effect("reports an open error as PersistenceError", () =>
    Effect.gen(function*() {
      Reflect.deleteProperty(globalThis, "indexedDB")
      try {
        const error = yield* Effect.flip(
          Effect.provide(Persistence.BackingPersistence, BrowserPersistence.layerBackingIndexedDb())
        )
        assert.instanceOf(error, Persistence.PersistenceError)
      } finally {
        Reflect.set(globalThis, "indexedDB", fakeIndexedDb)
      }
    }))

  it.effect("closes the connection on versionchange and reports later reads as PersistenceError", () =>
    withStore("users", undefined, (store) =>
      Effect.gen(function*() {
        yield* store.set("key1", { name: "Alice" }, undefined)
        yield* deleteDatabase(defaultDatabase)
        const error = yield* Effect.flip(store.get("key1"))
        assert.instanceOf(error, Persistence.PersistenceError)
        assert.propertyVal(error.cause, "name", "InvalidStateError")
      })))

  it.live("interrupts acquisition while another connection blocks deletion", () =>
    withDatabase(customDatabase, (held) =>
      Effect.gen(function*() {
        const request = globalThis.indexedDB.deleteDatabase(customDatabase)
        const deleted = new Promise<void>((resolve) => {
          request.onsuccess = () => resolve()
        })
        yield* Effect.promise(() =>
          new Promise<void>((resolve) => {
            request.onblocked = () => resolve()
          })
        )

        const opening = yield* withStore("users", { database: customDatabase }, () => Effect.void).pipe(
          Effect.forkChild
        )
        yield* Effect.yieldNow
        const cancel = yield* Effect.forkChild(Fiber.interrupt(opening))
        const interrupted = yield* Fiber.await(opening).pipe(Effect.timeoutOption(Duration.millis(100)))
        held.close()
        yield* Effect.promise(() => deleted)
        yield* Fiber.join(cancel)

        assert.isTrue(Option.isSome(interrupted), "Acquisition should interrupt before deletion completes")
        yield* deleteDatabase(customDatabase)
      })))

  it.effect("rolls back a batch when a request throws synchronously", () =>
    withStore("users", undefined, (store) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(store.setMany([
          ["key1", { name: "Alice" }, undefined],
          ["key2", { notCloneable: () => "Bob" }, undefined]
        ]))

        assert.instanceOf(error, Persistence.PersistenceError)
        assert.propertyVal(error.cause, "name", "DataCloneError")
        assert.isUndefined(yield* store.get("key1"))
      })))

  it.effect("setMany + getMany preserves order, missing keys, and duplicates", () =>
    Effect.gen(function*() {
      const backing = yield* Persistence.BackingPersistence
      const store = yield* backing.make("users")

      yield* store.setMany([
        ["key1", { name: "Alice" }, undefined],
        ["key2", { name: "Bob" }, undefined],
        ["key3", { name: "Charlie" }, undefined]
      ])

      const values = yield* store.getMany(["key3", "missing", "key1", "key1", "key2"])
      assert.deepStrictEqual(values, [
        { name: "Charlie" },
        undefined,
        { name: "Alice" },
        { name: "Alice" },
        { name: "Bob" }
      ])
    }).pipe(
      Effect.provide(BrowserPersistence.layerBackingIndexedDb())
    ))

  it.effect("remove", () =>
    Effect.gen(function*() {
      const backing = yield* Persistence.BackingPersistence
      const store = yield* backing.make("users")

      yield* store.setMany([
        ["key1", { name: "Alice" }, undefined],
        ["key2", { name: "Bob" }, undefined]
      ])

      yield* store.remove("key1")

      const values = yield* store.getMany(["key1", "key2"])
      assert.deepStrictEqual(values, [undefined, { name: "Bob" }])
    }).pipe(
      Effect.provide(BrowserPersistence.layerBackingIndexedDb())
    ))

  it.effect("clear only affects the current storeId", () =>
    Effect.gen(function*() {
      const backing = yield* Persistence.BackingPersistence
      const storeA = yield* backing.make("store-a")
      const storeB = yield* backing.make("store-b")

      yield* storeA.set("shared", { owner: "A" }, undefined)
      yield* storeA.set("only-a", { owner: "A" }, undefined)
      yield* storeB.set("shared", { owner: "B" }, undefined)

      yield* storeA.clear

      assert.deepStrictEqual(yield* storeA.get("shared"), undefined)
      assert.deepStrictEqual(yield* storeA.get("only-a"), undefined)
      assert.deepStrictEqual(yield* storeB.get("shared"), { owner: "B" })
    }).pipe(
      Effect.provide(BrowserPersistence.layerBackingIndexedDb())
    ))

  it.effect("TTL expiry performs lazy deletion", () =>
    Effect.gen(function*() {
      const backing = yield* Persistence.BackingPersistence
      const store = yield* backing.make("users")

      yield* store.set("ttl-key", { name: "expiring" }, Duration.seconds(10))

      const rowBefore = yield* getRawEntry(defaultDatabase, "users", "ttl-key").pipe(Effect.orDie)
      assert.isTrue(rowBefore !== undefined)

      yield* TestClock.adjust(Duration.seconds(11))

      const expired = yield* store.get("ttl-key")
      assert.deepStrictEqual(expired, undefined)

      const rowAfter = yield* getRawEntry(defaultDatabase, "users", "ttl-key").pipe(Effect.orDie)
      assert.deepStrictEqual(rowAfter, undefined)
    }).pipe(
      Effect.provide(BrowserPersistence.layerBackingIndexedDb())
    ))

  it.effect("store isolation across storeIds", () =>
    Effect.gen(function*() {
      const backing = yield* Persistence.BackingPersistence
      const storeA = yield* backing.make("store-a")
      const storeB = yield* backing.make("store-b")

      yield* storeA.set("same-key", { value: "A" }, undefined)
      yield* storeB.set("same-key", { value: "B" }, undefined)

      yield* storeA.remove("same-key")

      assert.deepStrictEqual(yield* storeA.get("same-key"), undefined)
      assert.deepStrictEqual(yield* storeB.get("same-key"), { value: "B" })
    }).pipe(
      Effect.provide(BrowserPersistence.layerBackingIndexedDb())
    ))

  it.effect("custom database option", () =>
    Effect.gen(function*() {
      yield* withStore("users", undefined, (store) => store.set("shared", { database: "default" }, undefined))

      yield* withStore("users", { database: customDatabase }, (store) =>
        store.set("shared", { database: "custom" }, undefined))

      const fromDefault = yield* withStore("users", undefined, (store) =>
        store.get("shared"))
      const fromCustom = yield* withStore("users", { database: customDatabase }, (store) =>
        store.get("shared"))

      assert.deepStrictEqual(fromDefault, { database: "default" })
      assert.deepStrictEqual(fromCustom, { database: "custom" })
    }))
})

const withStore = <A, E>(
  storeId: string,
  options: {
    readonly database?: string | undefined
  } | undefined,
  f: (store: Persistence.BackingPersistenceStore) => Effect.Effect<A, E>
) =>
  Effect.gen(function*() {
    const backing = yield* Persistence.BackingPersistence
    const store = yield* backing.make(storeId)
    return yield* f(store)
  }).pipe(Effect.provide(BrowserPersistence.layerBackingIndexedDb(options)))

const withDatabase = <A, R>(
  database: string,
  f: (db: IDBDatabase) => Effect.Effect<A, unknown, R>
): Effect.Effect<A, unknown, R> =>
  Effect.acquireUseRelease(
    idbRequest(() => globalThis.indexedDB.open(database, 1)),
    f,
    (db) => Effect.sync(() => db.close())
  )

const getRawEntry = (database: string, storeId: string, id: string): Effect.Effect<EntryRow | undefined, unknown> =>
  withDatabase(
    database,
    (db) => idbRequest(() => db.transaction("entries", "readonly").objectStore("entries").get([storeId, id]))
  )

const idbRequest = <A>(evaluate: () => IDBRequest<A>): Effect.Effect<A, unknown> =>
  Effect.flatMap(
    Effect.try({
      try: evaluate,
      catch: (cause) => cause
    }),
    (request) =>
      Effect.callback<A, unknown>((resume) => {
        if (request.readyState === "done") {
          resume(Effect.succeed(request.result))
          return
        }
        request.onsuccess = () => resume(Effect.succeed(request.result))
        request.onerror = () => resume(Effect.fail(request.error))
      })
  )

const deleteDatabase = (database: string): Effect.Effect<void, Error> =>
  Effect.callback((resume) => {
    const request = globalThis.indexedDB.deleteDatabase(database)
    request.onsuccess = () => resume(Effect.void)
    request.onerror = () => resume(Effect.fail(new Error("Could not delete the database", { cause: request.error })))
    request.onblocked = () => resume(Effect.fail(new Error("A connection blocked database deletion")))
  })
