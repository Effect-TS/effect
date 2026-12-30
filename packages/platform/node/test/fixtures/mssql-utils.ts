import { MssqlClient } from "@effect/sql-mssql"
import { Context, Effect, Layer, Redacted } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { inject } from "vitest"

// A fresh database on the server started by packages/sql/mssql/vitest.globalSetup.ts.
export class MssqlDatabase extends Context.Service<MssqlDatabase, {
  readonly server: string
  readonly port: number
  readonly database: string
  readonly username: string
  readonly password: Redacted.Redacted
  readonly encrypt: boolean
  readonly trustServer: boolean
}>()("test/MssqlDatabase") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function*() {
      const server = inject("mssqlServer")
      const config = {
        ...server,
        password: Redacted.make(server.password),
        // Deno doesn't enforce the TLS fragment limits Tedious needs for large
        // TDS writes, so only the Deno fixture runs unencrypted. Node keeps TLS.
        encrypt: !("Deno" in globalThis),
        trustServer: true
      }
      const sql = yield* MssqlClient.make({ ...config, database: "master" })
      const database = `test_${crypto.randomUUID().replaceAll("-", "")}`
      yield* sql.unsafe(`CREATE DATABASE ${database}`)
      return { ...config, database }
    }).pipe(
      Effect.scoped,
      Effect.provide(Reactivity.layer)
    )
  )

  static layerClientWith = (options: { readonly maxConnections?: number }) =>
    Layer.unwrap(Effect.gen(function*() {
      const database = yield* MssqlDatabase
      return MssqlClient.layer({ ...options, ...database })
    })).pipe(Layer.provideMerge(this.layer))

  static layerClient = this.layerClientWith({})
}
