import { MysqlClient } from "@effect/sql-mysql2"
import { Context, Data, Effect, Layer, Redacted, String } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { inject } from "vitest"

export class ContainerError extends Data.TaggedError("ContainerError")<{
  cause: unknown
}> {}

const withDatabase = (url: string, database: string) => {
  const parsed = new URL(url)
  parsed.pathname = `/${database}`
  return Redacted.make(parsed.toString())
}

// A fresh database on the server started by vitest.globalSetup.ts.
export class MysqlContainer extends Context.Service<MysqlContainer, {
  readonly url: Redacted.Redacted
  readonly rootUrl: Redacted.Redacted
}>()("test/MysqlContainer") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function*() {
      const server = inject("mysql")
      const database = `test_${crypto.randomUUID().replaceAll("-", "")}`
      const sql = yield* MysqlClient.make({ url: Redacted.make(server.rootUrl) })
      yield* sql.unsafe(`CREATE DATABASE ${database}`)
      yield* sql.unsafe(`GRANT ALL ON ${database}.* TO '${new URL(server.url).username}'@'%'`)
      return {
        url: withDatabase(server.url, database),
        rootUrl: withDatabase(server.rootUrl, database)
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(Reactivity.layer),
      Effect.mapError((cause) => new ContainerError({ cause }))
    )
  )

  static clientWith = (options: { readonly maxConnections?: number }) =>
    Layer.unwrap(
      Effect.gen(function*() {
        const container = yield* MysqlContainer
        return MysqlClient.layer({
          ...options,
          url: container.url
        })
      })
    )

  static client = this.clientWith({})

  static layerClient = this.client.pipe(Layer.provide(this.layer))

  // Root can inspect other connections' lock waits.
  static layerClientRoot = Layer.unwrap(
    Effect.gen(function*() {
      const container = yield* MysqlContainer
      return MysqlClient.layer({
        url: container.rootUrl
      })
    })
  ).pipe(Layer.provide(this.layer))

  static clientWithTransforms = Layer.unwrap(
    Effect.gen(function*() {
      const container = yield* MysqlContainer
      return MysqlClient.layer({
        url: container.url,
        transformQueryNames: String.camelToSnake,
        transformResultNames: String.snakeToCamel
      })
    })
  )
}
