// Shared RPC suite baseline.
import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"

RpcGroup.make(Rpc.make("Warmup", { success: Schema.String }))
