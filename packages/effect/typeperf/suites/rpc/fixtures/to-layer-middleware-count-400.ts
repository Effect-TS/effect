// Measures RpcGroup.toLayer service inference for 400 distinct RPC tags with
// different middleware, half of them streaming.
import { Context, Effect, Layer, Schema, Stream, Types } from "effect"
import { Rpc, RpcGroup, RpcMiddleware, RpcSchema } from "effect/rpc"

RpcGroup.make(Rpc.make("Warmup", { success: Schema.String }))

class Users extends Context.Service<Users, { readonly name: Effect.Effect<string> }>()("Users") {}
class Metrics extends Context.Service<Metrics, {}>()("Metrics") {}
class Tracing extends Context.Service<Tracing, {}>()("Tracing") {}
class Auth extends RpcMiddleware.Service<Auth, { provides: Users; requires: Metrics }>()("Auth") {}
class Audit extends RpcMiddleware.Service<Audit, { provides: Users; requires: Tracing }>()("Audit") {}

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
type GetTag = `Get${0 | 1}${Digit}${Digit}`
type WatchTag = `Watch${0 | 1}${Digit}${Digit}`
type Requests =
  | { [K in GetTag]: Rpc.Rpc<K, Schema.Void, Schema.String, Schema.Never, typeof Auth, Metrics> }[GetTag]
  | {
    [K in WatchTag]: Rpc.Rpc<
      K,
      Schema.Void,
      RpcSchema.Stream<Schema.String, Schema.Never>,
      Schema.Never,
      typeof Audit,
      Tracing
    >
  }[WatchTag]

declare const group: RpcGroup.RpcGroup<Requests>
declare const handlers:
  & Record<GetTag, () => Effect.Effect<string, never, Users>>
  & Record<WatchTag, () => Stream.Stream<string, never, Users>>

const layer = group.toLayer(handlers)

export const servicesAreMetricsAndTracing: Types.Equals<Layer.Services<typeof layer>, Metrics | Tracing> = true
