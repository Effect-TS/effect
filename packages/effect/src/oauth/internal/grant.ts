import * as Effect from "../../Effect.ts"
import * as Predicate from "../../Predicate.ts"
import type * as Grant from "../Grant.ts"
import type * as OAuthError from "../OAuthError.ts"
import * as V from "./validation.ts"

/** @internal */
export const TypeId = "~effect/oauth/Grant" as const

/** @internal */
export interface ResolvedGrant {
  readonly grantType: string
  /** Parameters serialized ahead of `grant_type` (extras and `resource` entries). */
  readonly leadingParameters: ReadonlyArray<readonly [string, string]>
  /** Parameters serialized after `grant_type` (`code`, `refresh_token`, `scope`, etc.). */
  readonly trailingParameters: ReadonlyArray<readonly [string, string]>
  readonly issuer?: string | undefined
  readonly clientId?: string | undefined
}

/** @internal */
export const validators = new WeakMap<
  Grant.Grant,
  () => Effect.Effect<ResolvedGrant, OAuthError.OAuthError>
>()

/** @internal */
export const resolveGrant = (
  grant: Grant.Grant
): Effect.Effect<ResolvedGrant, OAuthError.OAuthError> => {
  const validate = Predicate.isObject(grant) ? validators.get(grant) : undefined

  return validate === undefined
    ? Effect.fail(V.invalidArgument("Invalid OAuth grant"))
    : validate()
}
