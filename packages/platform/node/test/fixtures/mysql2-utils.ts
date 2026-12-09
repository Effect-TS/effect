import { MysqlClient } from "@effect/sql-mysql2"
import type { StartedMySqlContainer } from "@testcontainers/mysql"
import { MySqlContainer } from "@testcontainers/mysql"
import { Clock, Console, Context, Data, Effect, Layer, Redacted, String } from "effect"
import { SqlClient } from "effect/sql"

export class ContainerError extends Data.TaggedError("ContainerError")<{
  cause: unknown
}> {}

const withLiveServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
    Effect.provideService(Console.Console, Console.Console.defaultValue())
  )

let databases = 0

const runAdmin = (container: StartedMySqlContainer, statements: ReadonlyArray<string>) =>
  SqlClient.SqlClient.use((sql) => Effect.forEach(statements, (statement) => sql.unsafe(statement), { discard: true }))
    .pipe(
      Effect.provide(MysqlClient.layer({ url: Redacted.make(container.getConnectionUri(true)) })),
      Effect.timeout("10 seconds"),
      Effect.orDie,
      withLiveServices
    )

const makeMysqlContainer = () =>
  new MySqlContainer("mysql:lts")
    // lets the non-root test user create the triggers some tests use to pause statements
    .withCommand([
      "--log-bin-trust-function-creators=1",
      "--innodb-flush-log-at-trx-commit=0",
      "--sync-binlog=0"
    ])
    .withHealthCheck({
      test: [
        "CMD-SHELL",
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" mysqladmin ping --protocol TCP --host 127.0.0.1 --user root --silent"
      ],
      interval: 250,
      timeout: 1000,
      retries: 1000
    })

export class MysqlContainer extends Context.Service<
  MysqlContainer,
  StartedMySqlContainer
>()("test/MysqlContainer") {
  static readonly layer = Layer.effect(this)(
    Effect.acquireRelease(
      Effect.tryPromise({
        try: () => makeMysqlContainer().start(),
        catch: (cause) => new ContainerError({ cause })
      }),
      (container) => Effect.promise(() => container.stop())
    )
  )

  static client = Layer.unwrap(
    Effect.gen(function*() {
      const container = yield* MysqlContainer
      return MysqlClient.layer({
        url: Redacted.make(container.getConnectionUri())
      })
    })
  )

  static clientForDatabase = (database: string) =>
    Layer.unwrap(
      Effect.gen(function*() {
        const container = yield* MysqlContainer
        return MysqlClient.layer({
          host: container.getHost(),
          port: container.getPort(),
          database,
          username: container.getUsername(),
          password: Redacted.make(container.getUserPassword())
        })
      })
    )

  /**
   * A client for a database of its own on a shared container. Tests that each
   * need an empty database share one container this way, so container startup
   * stays out of their time budget. The database is dropped after the client
   * closes.
   */
  static layerClientDatabase = Layer.unwrap(
    Effect.gen(function*() {
      const container = yield* MysqlContainer
      const database = `test_${++databases}`
      const user = `'${container.getUsername()}'@'%'`
      yield* Effect.acquireRelease(
        runAdmin(container, [
          `CREATE DATABASE ${database}`,
          `GRANT ALL ON \`${database}\`.* TO ${user}`
        ]),
        () => runAdmin(container, [`DROP DATABASE IF EXISTS ${database}`])
      )
      return MysqlClient.layer({
        host: container.getHost(),
        port: container.getPort(),
        database,
        username: container.getUsername(),
        password: Redacted.make(container.getUserPassword())
      })
    })
  )

  static layerClient = this.client.pipe(Layer.provide(this.layer))

  static layerClientWithTransforms = Layer.unwrap(
    Effect.gen(function*() {
      const container = yield* MysqlContainer
      return MysqlClient.layer({
        url: Redacted.make(container.getConnectionUri()),
        transformQueryNames: String.camelToSnake,
        transformResultNames: String.snakeToCamel
      })
    })
  ).pipe(Layer.provide(this.layer))

  static layerVitest = Layer.effect(
    this,
    Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          new MySqlContainer("vitess/vttestserver:mysql80").withEnvironment({
            KEYSPACES: "test,unsharded",
            NUM_SHARDS: "1,1",
            MYSQL_BIND_HOST: "0.0.0.0",
            PORT: "3303"
          }).start(),
        catch: (cause) => new ContainerError({ cause })
      }),
      (container) => Effect.promise(() => container.stop())
    )
  )

  static layerClientVitess = this.client.pipe(Layer.provide(this.layerVitest))
}
