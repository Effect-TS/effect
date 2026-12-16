import { PgClient } from "@effect/sql-pg"
import { Config, Context, Effect, Layer, type Scope } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, type SqlError } from "effect/sql"
import { describe, expect, it } from "tstyche"

class Prefix extends Context.Service<Prefix, string>()("Prefix") {}

const onAcquire = Effect.andThen(Effect.service(Reactivity.Reactivity), Effect.service(Prefix)).pipe(Effect.asVoid)

describe("PgClient onAcquire", () => {
  it("combines configuration and hook requirements", () => {
    class Host extends Context.Service<Host, string>()("Host") {}
    const layer = PgClient.layerConfig({
      host: Config.String("host").pipe(Config.mapEffect(() => Host)),
      onAcquire: Config.succeed(onAcquire)
    })
    expect<Layer.Services<typeof layer>>().type.toBe<Host | Prefix>()
  })

  it("accepts different field services combined before layer construction", () => {
    class Host extends Context.Service<Host, string>()("Host") {}
    class Port extends Context.Service<Port, number>()("Port") {}
    const fields = {
      host: Config.String("host").pipe(Config.mapEffect(() => Host)),
      port: Config.Int("port").pipe(Config.mapEffect(() => Port)),
      onAcquire: Config.succeed(onAcquire)
    }
    const combined = PgClient.layerConfig(Config.all(fields))
    const unwrapped = PgClient.layerConfig(Config.unwrap(fields))
    expect<Layer.Services<typeof combined>>().type.toBe<Host | Port | Prefix>()
    expect<Layer.Services<typeof unwrapped>>().type.toBe<Host | Port | Prefix>()
  })

  it("propagates the hook's requirements, except those the layers supply", () => {
    expect(PgClient.make({ onAcquire })).type.toBe<
      Effect.Effect<
        PgClient.PgClient & SqlClient.SqlClient,
        SqlError.SqlError,
        Scope.Scope | Reactivity.Reactivity | Prefix
      >
    >()
    expect(PgClient.layer({ onAcquire })).type.toBe<
      Layer.Layer<PgClient.PgClient | SqlClient.SqlClient, SqlError.SqlError, Prefix>
    >()
    expect(PgClient.layerConfig({ onAcquire: Config.succeed(onAcquire) })).type.toBe<
      Layer.Layer<PgClient.PgClient | SqlClient.SqlClient, Config.ConfigError | SqlError.SqlError, Prefix>
    >()
  })
})

const program = Effect.service(PgClient.PgClient).pipe(Effect.asVoid)
const sqlClient = Layer.succeed(SqlClient.SqlClient, {} as SqlClient.SqlClient)

describe("PgClient", () => {
  it("is not provided by a SqlClient layer", () => {
    expect(Effect.provide(program, sqlClient)).type.toBe<Effect.Effect<void, never, PgClient.PgClient>>()
    expect(Layer.provide(Layer.effectDiscard(program), sqlClient)).type.toBe<
      Layer.Layer<never, never, PgClient.PgClient>
    >()
  })

  it("yields a client that is also a SqlClient", () => {
    expect(Effect.service(PgClient.PgClient)).type.toBeAssignableTo<
      Effect.Effect<PgClient.PgClient & SqlClient.SqlClient, never, PgClient.PgClient>
    >()
  })

  it("rejects incorrect requirement annotations", () => {
    expect<Effect.Effect<void, never, SqlClient.SqlClient>>().type.not.toBeAssignableFrom(program)
    expect<Effect.Effect<void, never, PgClient.PgClient>>().type.not.toBeAssignableFrom(
      Effect.service(SqlClient.SqlClient).pipe(Effect.asVoid)
    )
  })
})
