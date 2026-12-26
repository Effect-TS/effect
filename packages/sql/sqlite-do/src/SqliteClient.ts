/**
 * Connects Effect SQL to SQLite storage inside Cloudflare Durable Objects.
 *
 * Provides `SqliteClient` and the generic `SqlClient` service. Pass `db` for
 * queries only. For transactions and migrations, pass `storage` or pair `db`
 * with its bound `transaction` method. SQLite blobs are returned as
 * `Uint8Array`. The client does not support `updateValues`.
 *
 * Transactions use `storage.transaction()` instead of transaction SQL, and
 * hold the connection until storage completes. A failed or interrupted nested
 * transaction rolls back only itself, unless the failure reaches the parent.
 *
 * A storage is one connection, shared by every client created over it. A
 * transaction or `reserve` holds it until it finishes, so statements,
 * transactions and reservations on all of those clients wait for it. A stream
 * holds it only to execute its statement: an open stream does not block other
 * statements, and can return the uncommitted rows of a later transaction. SQL
 * that runs on the storage without a client does not wait.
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
import type * as Scope from "effect/Scope"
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

interface StorageState {
  readonly transactionService: TransactionService
  /** Held by the open transaction or reservation, and by other statements while they execute. */
  readonly semaphore: Semaphore.Semaphore
}

// A storage is one connection, whichever client uses it, so its clients share
// the state that a client of another driver keeps to itself.
const storageStates = new WeakMap<SqlStorage, StorageState>()

const storageStateFor = (storage: SqlStorage): StorageState => {
  let state = storageStates.get(storage)
  if (state === undefined) {
    state = {
      transactionService: Context.Service(
        `@effect/sql-sqlite-do/SqliteClient/SqliteTransaction/${storageIdCounter++}`
      ),
      semaphore: Semaphore.makeUnsafe(1)
    }
    storageStates.set(storage, state)
  }
  return state
}

// The key of the innermost transaction opened by any client in this module.
const CurrentTransactionService = Context.Reference<TransactionService | undefined>(
  "@effect/sql-sqlite-do/SqliteClient/CurrentTransactionService",
  { defaultValue: () => undefined }
)

/**
 * Configuration for a Cloudflare Durable Object SQLite client. When supplied,
 * `storage` takes precedence over both `db` and `transaction`.
 *
 * @stability unstable
 * @category models
 * @since 4.0.0
 */
export interface SqliteClientConfig {
  readonly db?: SqlStorage | undefined
  readonly storage?: DurableObjectStorage | undefined
  /** Transaction method bound to the Durable Object storage that owns `db`. */
  readonly transaction?: DurableObjectStorage["transaction"] | undefined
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
  transaction: DurableObjectStorage["transaction"],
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
      const done: Promise<Exit.Exit<void, SqlError>> = transaction((txn) =>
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
    const transaction = options.storage ? options.storage.transaction.bind(options.storage) : options.transaction

    if (db === undefined) {
      return yield* Effect.die("SqliteClient.make requires either a Durable Object storage or sql storage")
    }
    const sqlStorage = db
    const { semaphore, transactionService } = storageStateFor(sqlStorage)

    // `permit` wraps the execution of each statement, which is synchronous.
    const makeConnection = (
      permit: <A>(statement: Effect.Effect<A, SqlError>) => Effect.Effect<A, SqlError>
    ) => {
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

      const run = <A>(sql: string, params: ReadonlyArray<unknown>, read: (cursor: SqlStorageCursor<any>) => A) =>
        permit(Effect.try({ try: () => read(sqlStorage.exec(sql, ...params)), catch: statementError }))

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
          // Only the execution is under the permit. The rows are read without it.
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
    }

    // Transactions and reservations hold the permit until their scope closes.
    const connection = makeConnection(identity)
    const lease = Effect.as(semaphore.takeScoped(1), connection)
    // Every other statement takes the permit itself.
    const shared = makeConnection(semaphore.withPermit)
    // Inside a transaction the permit is already held, whichever client opened it.
    const reserve = Effect.withFiber<Connection, SqlError, Scope.Scope>((fiber) => {
      const transaction = Context.getOrUndefined(fiber.context, transactionService)
      return transaction === undefined ? lease : Client.activeTransactionConnection(transaction)
    })

    const spanAttributes = Object.entries({
      [ATTR_DB_SYSTEM_NAME]: "sqlite",
      ...options.spanAttributes
    })

    const client = (yield* Client.make({
      driver: "sqlite-do",
      acquirer: Effect.succeed(shared),
      borrower: (f) => f(shared),
      transactionAcquirer: reserve,
      compiler,
      transactionService,
      spanAttributes,
      transformRows
    })) as SqliteClient & Client.SqlClient

    return Object.assign(client, {
      [TypeId]: TypeId as TypeId,
      config: options,
      withTransaction: transaction
        ? makeStorageBackedWithTransaction(transaction, connection, lease, transactionService, spanAttributes)
        : makeUnsupportedWithTransaction(
          "Transactions require Durable Object storage. Pass storage or a bound transaction method with db"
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
export const layerConfig = <R = never>(
  config: Config.Wrap<SqliteClientConfig, R>
): Layer.Layer<
  SqliteClient | Client.SqlClient,
  Config.ConfigError,
  Exclude<Exclude<R, Scope.Scope>, Reactivity.Reactivity>
> =>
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
