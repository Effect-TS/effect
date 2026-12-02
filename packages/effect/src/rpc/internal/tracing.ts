import * as Context from "../../Context.ts"
import { constUndefined } from "../../Function.ts"

/**
 * Optional tracing identity stored on an `RpcGroup`. It qualifies
 * `rpc.method` and the default span name as `${namespace}/${tag}`, and adds
 * `attributes` to every client and server span.
 *
 * @internal
 */
export const GroupTracing = Context.Reference<
  {
    readonly namespace: string
    readonly attributes: Record<string, unknown>
  } | undefined
>("effect/rpc/internal/tracing/GroupTracing", { defaultValue: constUndefined })

/**
 * Computes the `rpc.method` value from the group tracing identity and RPC tag.
 *
 * @internal
 */
export const methodName = (group: typeof GroupTracing.Service, tag: string): string =>
  group === undefined ? tag : `${group.namespace}/${tag}`

/**
 * Names the span after the RPC method, or `${spanPrefix}.${method}` when a
 * prefix is configured.
 *
 * @internal
 */
export const spanName = (spanPrefix: string | undefined, method: string): string =>
  spanPrefix === undefined ? method : `${spanPrefix}.${method}`

/**
 * Default RPC span attributes, overridden by user `spanAttributes` and group
 * tracing attributes.
 *
 * @internal
 */
export const spanAttributes = (
  group: typeof GroupTracing.Service,
  method: string,
  attributes: Record<string, unknown> | undefined
): Record<string, unknown> => ({
  "rpc.system.name": "effect_rpc",
  "rpc.method": method,
  ...attributes,
  ...group?.attributes
})
