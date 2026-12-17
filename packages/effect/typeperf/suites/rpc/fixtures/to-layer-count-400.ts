// Measures RpcGroup.toLayer service inference for 400 distinct RPC tags.
import { Context, Effect, Layer, Schema, Types } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"

RpcGroup.make(Rpc.make("Warmup", { success: Schema.String }))

class Users extends Context.Service<Users, { readonly name: Effect.Effect<string> }>()("Users") {}

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
type Tag = `Get${0 | 1 | 2 | 3}${Digit}${Digit}`
type Requests = { [K in Tag]: Rpc.Rpc<K, Schema.Void, Schema.String> }[Tag]

declare const group: RpcGroup.RpcGroup<Requests>
declare const handlers: Record<Tag, () => Effect.Effect<string, never, Users>>

const layer = group.toLayer(handlers)

export const servicesAreUsers: Types.Equals<Layer.Services<typeof layer>, Users> = true
