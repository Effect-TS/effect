import * as Context from "../../Context.ts"
import { constUndefined } from "../../Function.ts"

/**
 * Optional method namespace stored on an `RpcGroup`, used to qualify
 * `rpc.method` and the default span name as `${namespace}/${tag}`.
 *
 * @internal
 */
export const MethodNamespace = Context.Reference<string | undefined>(
  "effect/rpc/internal/tracing/MethodNamespace",
  { defaultValue: constUndefined }
)

/**
 * Computes the `rpc.method` value from an optional group namespace and RPC tag.
 *
 * @internal
 */
export const methodName = (namespace: string | undefined, tag: string): string =>
  namespace === undefined ? tag : `${namespace}/${tag}`

/**
 * Names the span after the RPC method, or `${spanPrefix}.${method}` when a
 * prefix is configured.
 *
 * @internal
 */
export const spanName = (spanPrefix: string | undefined, method: string): string =>
  spanPrefix === undefined ? method : `${spanPrefix}.${method}`

/**
 * Default RPC span attributes, overridden by user `spanAttributes`.
 *
 * @internal
 */
export const spanAttributes = (
  method: string,
  attributes: Record<string, unknown> | undefined
): Record<string, unknown> => ({
  "rpc.system.name": "effect_rpc",
  "rpc.method": method,
  ...attributes
})
