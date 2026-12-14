import * as Context from "../../Context.ts"
import { constUndefined } from "../../Function.ts"

/**
 * Optional `RpcGroup` annotation that qualifies `rpc.method` and default span
 * names as `${namespace}/${tag}` and adds attributes to client and server spans.
 *
 * @internal
 */
export const GroupTracing = Context.Reference<
  {
    readonly namespace: string
    readonly attributes: Record<string, unknown>
  } | undefined
>("effect/rpc/internal/tracing/GroupTracing", { defaultValue: constUndefined })

/** @internal */
export const methodName = (group: typeof GroupTracing.Service, tag: string): string =>
  group === undefined ? tag : `${group.namespace}/${tag}`

/** @internal */
export const spanName = (spanPrefix: string | undefined, method: string): string =>
  spanPrefix === undefined ? method : `${spanPrefix}.${method}`

/**
 * User `spanAttributes` override defaults. Group attributes take precedence
 * over both.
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
