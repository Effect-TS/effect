import * as Effect from "../../Effect.ts"
import * as Redacted from "../../Redacted.ts"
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

const clientAuthOwnedKeys: ReadonlySet<string> = new Set([
  "grant_type",
  "client_id",
  "client_secret",
  "client_assertion",
  "client_assertion_type"
])

// oxlint-disable-next-line no-control-regex -- Reject control characters in grant types and form keys.
const controlChars = /[\r\n\u0000-\u001f\u007f]/u

/** @internal */
export const resolveGrant = Effect.fnUntraced(function*(
  grant: Grant.Grant
): Effect.fn.Return<ResolvedGrant, OAuthError.OAuthError> {
  const grantType = yield* V.configuration(V.text(128), grant.grantType, "Invalid grant_type")

  if (controlChars.test(grantType)) {
    return yield* V.invalidArgument("Invalid grant_type")
  }

  const issuer = grant.issuer === undefined
    ? undefined
    : yield* V.configuration(V.Issuer, grant.issuer, "Invalid grant issuer")

  const clientId = grant.clientId === undefined
    ? undefined
    : yield* V.configuration(V.text(1024), grant.clientId, "Invalid grant clientId")

  const out: Array<readonly [string, string]> = []
  const seenSingleton = new Set<string>()
  const singletonKeys = grantType === "authorization_code"
    ? new Set(["code", "redirect_uri", "code_verifier"])
    : grantType === "refresh_token"
    ? new Set(["refresh_token", "scope"])
    : grantType === "client_credentials"
    ? new Set(["scope"])
    : undefined

  for (const [key, value] of grant.parameters) {
    if (key.length === 0 || key.length > 256 || controlChars.test(key)) {
      return yield* V.invalidArgument("Invalid grant parameter key")
    }

    const lower = key.toLowerCase()

    if (clientAuthOwnedKeys.has(lower)) {
      return yield* V.invalidArgument("Grant parameters cannot set grant_type or client auth keys")
    }

    if (singletonKeys !== undefined && singletonKeys.has(lower)) {
      if (seenSingleton.has(lower)) {
        return yield* V.invalidArgument(`Duplicate grant parameter: ${key}`)
      }
      seenSingleton.add(lower)
    }

    const revealed = yield* V.revealString(
      value,
      () => V.invalidArgument("Grant parameter value is unavailable")
    )

    if (grantType === "authorization_code") {
      if (lower === "code" && (revealed.length === 0 || revealed.length > 16384)) {
        return yield* V.invalidArgument("Invalid authorization code")
      }
      if (lower === "code_verifier") {
        yield* V.configuration(V.Verifier, Redacted.make(revealed), "Invalid PKCE verifier")
      }
      if (lower === "redirect_uri") {
        yield* V.configuration(V.Callback, revealed, "Invalid redirectUri")
      }
    } else if (grantType === "refresh_token") {
      if (lower === "refresh_token" && (revealed.length === 0 || revealed.length > 16384)) {
        return yield* V.invalidArgument("Invalid refresh token")
      }
    }

    if (lower === "resource") {
      yield* V.configuration(V.Resource, revealed, "Invalid grant resource parameter")
    }

    out.push([key, revealed])
  }

  // Keep extras/resources placed ahead of the primary grant credential before
  // `grant_type` for standard code/refresh grants.
  const primaryKey = grantType === "refresh_token"
    ? "refresh_token"
    : grantType === "authorization_code"
    ? "code"
    : undefined

  const splitIndex = primaryKey === undefined ? -1 : out.findIndex(([key]) => key === primaryKey)

  return {
    grantType,
    leadingParameters: splitIndex > 0 ? out.slice(0, splitIndex) : [],
    trailingParameters: splitIndex > 0 ? out.slice(splitIndex) : out,
    ...(issuer === undefined ? {} : { issuer }),
    ...(clientId === undefined ? {} : { clientId })
  }
})
