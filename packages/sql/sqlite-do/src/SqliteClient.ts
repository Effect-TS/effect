/**
 * Connects Effect SQL to SQLite storage inside Cloudflare Durable Objects.
 *
 * Provides `SqliteClient` and the generic `SqlClient` service. Pass `db` for
 * queries only, or `storage` for transactions and migrations. SQLite blobs are
 * returned as `Uint8Array`; `updateValues` is unsupported.
 *
 * Transactions use `storage.transaction()` instead of transaction SQL, and
 * hold the connection until storage completes. A failed or interrupted nested
 * transaction rolls back only itself, unless the failure reaches the parent.
 *
 * A storage transaction covers every statement on its storage, so while one
 * client has a transaction open, statements and transactions on other clients
 * over the same storage wait for it. A stream that is already open keeps
 * reading, and can return the transaction's uncommitted rows. SQL that runs on
 * the storage without a client does not wait.
 *
 * Fibers that inherit the transaction context must finish their transaction
 * work before the transaction exits; later use can bypass the connection
 * semaphore.
 *
 * Avoid waiting on timers inside a transaction. If a timer scheduled before the
 * transaction comes due while it is open, workerd blocks every later timer,
 * including `Effect.sleep` and `Effect.yieldNow` in the body, until it resets
 * the Durable Object. Running the application with `new MixedScheduler("sync")`
 * avoids Effect's scheduler timers, but not those of `Effect.sleep`.
 *
 * @stability unstable
 * @since 4.0.0
 */
import type {
  DurableObjectStorage,
  DurableObjectTransaction,
  SqlStorage,
  SqlStorageCursor
} from "@cloudflare/workers-types"
import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { identity } from "effect/Function"
import * as Layer from "effect/Layer"
import * as Reactivity from "effect/reactivity/Reactivity"
import * as Rec from "effect/Record"
import * as Scheduler from "effect/Scheduler"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as Client from "effect/sql/SqlClient"
import type { Connection } from "effect/sql/SqlConnection"
import { classifySqliteError, SqlError, UnknownError } from "effect/sql/SqlError"
import * as Statement from "effect/sql/Statement"
import * as Stream from "effect/Stream"

const ATTR_DB_SYSTEM_NAME = "db.system.name"

const classifyError = (cause: unknown, message: string, operation: string) =>
  classifySqliteError(sqliteCauseWithCode(cause), { message, operation })

// workerd only exposes the SQLite codes at the end of the message:
// `<message>: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)`
const sqliteCauseWithCode = (cause: unknown): unknown => {
  if (!(cause instanceof Error) || "code" in cause || "errno" in cause) {
    return cause
  }
  const match = /: (SQLITE_\w+)(?: \(extended: (SQLITE_\w+)\))?$/.exec(cause.message)
  if (match === null) {
    return cause
  }
  const code = match[2] ?? match[1]
  const constraint = cause.message.slice(0, match.index).split("UNIQUE constraint failed: ")[1]
  return Object.assign(cause, constraint === undefined ? { code } : { code, constraint })
}

/**
 * Runtime type identifier used to mark Cloudflare Durable Object `SqliteClient` values.
 *
 * @stability unstable
 * @category type IDs
 * @since 4.0.0
 */
export const TypeId: TypeId = "~@effect/sql-sqlite-do/SqliteClient"

/**
 * Type-level identifier used to mark Cloudflare Durable Object `SqliteClient` values.
 *
 * @stability unstable
 * @category type IDs
 * @since 4.0.0
 */
export type TypeId = "~@effect/sql-sqlite-do/SqliteClient"

/**
 * Cloudflare Durable Object SQLite client service, extending `SqlClient` with its configuration. `updateValues` is not supported.
 *
 * @stability unstable
 * @category services
 * @since 4.0.0
 */
export interface SqliteClient extends Client.Base {
  readonly [TypeId]: TypeId
  readonly config: SqliteClientConfig

  /** Not supported in sqlite */
  readonly updateValues: never
}

/**
 * Service tag for the Cloudflare Durable Object SQLite client service.
 *
 * **When to use**
 *
 * Use to access or provide a Durable Object SQLite client through the Effect
 * context.
 *
 * @stability unstable
 * @category services
 * @since 4.0.0
 */
export const SqliteClient = Context.Service<SqliteClient, SqliteClient & Client.SqlClient>(
  "@effect/sql-sqlite-do/SqliteClient"
)

type TransactionService = Client.SqlClient["transactionService"]

let storageIdCounter = 0

// Taking and releasing permits schedules the wakes of waiters. As a timer, a wake
// could still be pending when another client's transaction opens, and workerd
// would then block the timers of the transaction body. Microtasks always run.
const wakeInMicrotask = Effect.provideService(Scheduler.Scheduler, new Scheduler.MixedScheduler("sync"))

interface Lock {
  readonly withPermit: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  /** Holds the permit until the scope closes. */
  readonly lease: Effect.Effect<void, never, Scope.Scope>
}

// A one-permit semaphore that is only reachable through `wakeInMicrotask`.
const makeLock = (): Lock => {
  const semaphore = Semaphore.makeUnsafe(1)
  return {
    withPermit: (effect) => wakeInMicrotask(semaphore.withPermit(effect)),
    // Takes the permit into a scope of its own, so that its release runs under
    // `wakeInMicrotask` too. `takeScoped` cannot lose the permit if it is
    // interrupted.
    lease: Effect.flatMap(
      Effect.acquireRelease(Scope.make(), (scope, exit) => wakeInMicrotask(Scope.close(scope, exit))),
      (scope) => wakeInMicrotask(Scope.provide(semaphore.takeScoped(1), scope))
    )
  }
}

interface SharedState {
  readonly transactionService: TransactionService
  /** Held by the open transaction, and by other statements only while they execute. */
  readonly transactionLock: Lock
}

// Shared by clients over the same storage, because a transaction covers every
// statement on its storage, whichever client runs it.
const sharedStates = new WeakMap<SqlStorage, SharedState>()

const sharedStateFor = (storage: SqlStorage): SharedState => {
  let state = sharedStates.get(storage)
  if (state === undefined) {
    state = {
      transactionService: Context.Service(
        `@effect/sql-sqlite-do/SqliteClient/SqliteTransaction/${storageIdCounter++}`
      ),
      transactionLock: makeLock()
    }
    sharedStates.set(storage, state)
  }
  return state
}

// The key of the innermost transaction opened by any client in this module.
const CurrentTransactionService = Context.Reference<TransactionService | undefined>(
  "@effect/sql-sqlite-do/SqliteClient/CurrentTransactionService",
  { defaultValue: () => undefined }
)

/**
 * Configuration for a Cloudflare Durable Object SQLite client, including either a `SqlStorage` handle or the full `DurableObjectStorage` for transaction support, span attributes, and query/result name transforms.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface SqliteClientConfig {
  readonly db?: SqlStorage | undefined
  readonly storage?: DurableObjectStorage | undefined
  readonly spanAttributes?: Record<string, unknown> | undefined

  readonly transformResultNames?: ((str: string) => string) | undefined
  readonly transformQueryNames?: ((str: string) => string) | undefined
}

const unsupportedTransaction = (message: string, operation: string) =>
  new SqlError({
    reason: new UnknownError({
      cause: new Error(message),
      message,
      operation
    })
  })

const makeUnsupportedWithTransaction =
  (message: string): Client.SqlClient["withTransaction"] =>
  <R, E, A>(_effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | SqlError, R> =>
    Effect.fail(unsupportedTransaction(message, "transaction"))

interface StorageLevel {
  readonly txn: DurableObjectTransaction
  readonly resolve: () => void
  readonly done: Promise<Exit.Exit<void, SqlError>>
}

const makeStorageBackedWithTransaction = (
  storage: DurableObjectStorage,
  connection: Connection,
  acquirer: Effect.Effect<Connection, never, Scope.Scope>,
  transactionService: TransactionService,
  spanAttributes: ReadonlyArray<readonly [string, unknown]>
): Client.SqlClient["withTransaction"] => {
  // The open storage transaction at each depth. Transactions at the same depth
  // never overlap.
  const levels: Array<StorageLevel> = []

  // Parks the storage callback so the body runs on the fiber.
  const open = (id: number) =>
    Effect.callback<void, SqlError>((resume) => {
      const done: Promise<Exit.Exit<void, SqlError>> = storage.transaction((txn) =>
        new Promise<void>((resolve) => {
          resume(Effect.sync(() => {
            levels[id] = { txn, resolve, done }
          }))
        })
      ).then(
        () => Exit.void,
        (cause) => {
          const exit = Exit.fail(new SqlError({ reason: classifyError(cause, "Failed transaction", "transaction") }))
          // Only takes effect if storage rejects before the callback starts.
          resume(exit)
          return exit
        }
      )
    })

  const close = (id: number) =>
    Effect.suspend(() => {
      const level = levels[id]
      levels.length = id
      level.resolve()
      return Effect.flatten(Effect.promise(() => level.done))
    })

  // Uses `txn.rollback()` because rejecting a nested callback can abort its parent.
  const rollback = (id: number) => Effect.sync(() => levels[id].txn.rollback())

  const withTransaction = Client.makeWithTransaction({
    transactionService,
    spanAttributes,
    acquireConnection: (restore) => restore(acquirer),
    begin: () => open(0),
    savepoint: (_, id) => open(id),
    releaseSavepoint: (_, id) => close(id),
    commit: () => close(0),
    rollback: () => Effect.andThen(rollback(0), close(0)),
    // `releaseSavepoint` runs next and closes the level.
    rollbackSavepoint: (_, id) => rollback(id)
  })

  return <R, E, A>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | SqlError, R> =>
    Effect.withFiber((fiber) => {
      // The reference can outlive its transaction, such as in `afterCommit`, so
      // the transaction itself has to be in the context too.
      const current = fiber.getRef(CurrentTransactionService)
      const transaction = current && Context.getOrUndefined(fiber.context, current)
      if (transaction !== undefined && transaction[0] !== connection) {
        return Effect.fail(
          unsupportedTransaction(
            "Transactions cannot use a connection from a different SQLite client",
            "transaction"
          )
        )
      }
      return withTransaction(Effect.provideService(effect, CurrentTransactionService, transactionService))
    }).pipe(
      // The storage transaction closes the input gate, blocking dispatcher tasks until it completes.
      Effect.provideService(Scheduler.PreventSchedulerYield, true)
    )
}

/**
 * Creates a scoped Cloudflare Durable Object SQLite client around Durable Object SQLite storage, serializing access and converting returned `ArrayBuffer` values to `Uint8Array`.
 *
 * @stability unstable
 * @category constructors
 * @since 4.0.0
 */
export const make = (
  options: SqliteClientConfig
): Effect.Effect<SqliteClient & Client.SqlClient, never, Scope.Scope | Reactivity.Reactivity> =>
  Effect.gen(function*() {
    const compiler = Statement.makeCompilerSqlite(options.transformQueryNames)
    const transformRows = options.transformResultNames
      ? Statement.defaultTransforms(options.transformResultNames).array
      : undefined
    const db = options.storage?.sql ?? options.db

    if (db === undefined) {
      return yield* Effect.die("SqliteClient.make requires either a Durable Object storage or sql storage")
    }
    const sqlStorage = db
    const { transactionLock, transactionService } = sharedStateFor(sqlStorage)

    const makeConnection = Effect.gen(function*() {
      function* readRows(cursor: SqlStorageCursor<any>) {
        const columns = cursor.columnNames
        for (const result of cursor.raw()) {
          const obj: any = {}
          for (let i = 0; i < columns.length; i++) {
            const value = result[i]
            Rec.assignProperty(obj, columns[i], value instanceof ArrayBuffer ? new Uint8Array(value) : value)
          }
          yield obj
        }
      }

      const statementError = (cause: unknown) =>
        new SqlError({ reason: classifyError(cause, "Failed to execute statement", "execute") })

      // Executes under the transaction lock, which keeps the statement out of
      // another client's open transaction. Execution is synchronous, so open
      // streams and reservations never hold the lock, and a transaction on
      // another client can run inside them.
      const run = <A>(
        sql: string,
        params: ReadonlyArray<unknown>,
        read: (cursor: SqlStorageCursor<any>) => A
      ): Effect.Effect<A, SqlError> => {
        const statement = Effect.try({ try: () => read(sqlStorage.exec(sql, ...params)), catch: statementError })
        return Effect.withFiber((fiber) =>
          Context.getOrUndefined(fiber.context, transactionService) === undefined
            ? transactionLock.withPermit(statement)
            : statement
        )
      }

      const runStatement = (sql: string, params: ReadonlyArray<unknown>) =>
        run(sql, params, (cursor) => Array.from(readRows(cursor)))

      const runValues = (sql: string, params: ReadonlyArray<unknown>) =>
        run(sql, params, (cursor) =>
          Array.from(cursor.raw(), (row) => {
            for (let i = 0; i < row.length; i++) {
              const value = row[i]
              if (value instanceof ArrayBuffer) {
                row[i] = new Uint8Array(value) as any
              }
            }
            return row
          }))

      return identity<Connection>({
        execute(sql, params, transformRows) {
          return transformRows
            ? Effect.map(runStatement(sql, params), transformRows)
            : runStatement(sql, params)
        },
        executeRaw(sql, params) {
          return runStatement(sql, params)
        },
        executeValues(sql, params) {
          return runValues(sql, params)
        },
        executeValuesUnprepared(sql, params) {
          return runValues(sql, params)
        },
        executeUnprepared(sql, params, transformRows) {
          return transformRows
            ? Effect.map(runStatement(sql, params), transformRows)
            : runStatement(sql, params)
        },
        executeStream(sql, params, transformRows) {
          // Executes here rather than on the first pull, which is outside the lock.
          return Stream.unwrap(
            run(sql, params, (cursor) => Stream.fromIteratorSucceed(readRows(cursor), 128))
          ).pipe(
            Stream.catchCauseFilter(Cause.findDefect, (defect) => Stream.fail(statementError(defect))),
            transformRows
              ? Stream.mapArray((chunk) => transformRows(chunk) as any)
              : identity
          )
        }
      })
    })

    const connectionLock = makeLock()
    const connection = yield* makeConnection

    // Streams and reservations hold the permit until their scope closes.
    const connectionLease = Effect.as(connectionLock.lease, connection)
    // `reserve` uses this directly. Inside a transaction it must not wait for the
    // permit, whose holder can be waiting for that transaction to end.
    const acquirer = Effect.withFiber<Connection, SqlError, Scope.Scope>((fiber) => {
      const transaction = Context.getOrUndefined(fiber.context, transactionService)
      return transaction === undefined ? connectionLease : Client.activeTransactionConnection(transaction)
    })
    // Takes the lock last, so waiting for this client never blocks other clients.
    const transactionAcquirer = Effect.tap(connectionLease, () => transactionLock.lease)

    const spanAttributes = Object.entries({
      [ATTR_DB_SYSTEM_NAME]: "sqlite",
      ...options.spanAttributes
    })

    const client = (yield* Client.make({
      driver: "sqlite-do",
      acquirer,
      borrower: (f) => connectionLock.withPermit(f(connection)),
      compiler,
      transactionService,
      spanAttributes,
      transformRows
    })) as SqliteClient & Client.SqlClient

    return Object.assign(client, {
      [TypeId]: TypeId as TypeId,
      config: options,
      withTransaction: options.storage
        ? makeStorageBackedWithTransaction(
          options.storage,
          connection,
          transactionAcquirer,
          transactionService,
          spanAttributes
        )
        : makeUnsupportedWithTransaction(
          "Transactions require Durable Object storage; pass ctx.storage as the storage option"
        )
    })
  })

/**
 * Creates a layer from a `Config`-wrapped Durable Object SQLite client configuration, providing both `SqliteClient` and `SqlClient`.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layerConfig = (
  config: Config.Wrap<SqliteClientConfig>
): Layer.Layer<SqliteClient | Client.SqlClient, Config.ConfigError> =>
  Layer.effectContext(
    Config.unwrap(config).pipe(
      Effect.flatMap(make),
      Effect.map((client) =>
        Context.make(SqliteClient, client).pipe(
          Context.add(Client.SqlClient, client)
        )
      )
    )
  ).pipe(Layer.provide(Reactivity.layer))

/**
 * Creates a layer from a concrete Durable Object SQLite client configuration, providing both `SqliteClient` and `SqlClient`.
 *
 * @stability unstable
 * @category layers
 * @since 4.0.0
 */
export const layer = (
  config: SqliteClientConfig
): Layer.Layer<SqliteClient | Client.SqlClient> =>
  Layer.effectContext(
    Effect.map(make(config), (client) =>
      Context.make(SqliteClient, client).pipe(
        Context.add(Client.SqlClient, client)
      ))
  ).pipe(Layer.provide(Reactivity.layer))
