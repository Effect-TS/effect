import { assert } from "@effect/vitest"
import { Digest, Mac, SecureRandom, Signature } from "effect/crypto"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import { ClientAuth, Discovery, Grant, type OAuth, OAuthError } from "effect/oauth"
import * as Redacted from "effect/Redacted"
import type * as Schema from "effect/Schema"

export const cryptoLayer = Layer.mergeAll(
  Digest.layerWebCrypto,
  Mac.layerWebCrypto,
  Signature.layerWebCrypto
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

export const metadata: Discovery.Metadata = {
  issuer: "https://issuer.example/tenant/",
  authorization_endpoint: "https://issuer.example/authorize",
  token_endpoint: "https://issuer.example/token",
  jwks_uri: "https://issuer.example/jwks",
  revocation_endpoint: "https://issuer.example/revoke",
  code_challenge_methods_supported: ["S256"],
  response_types_supported: ["code"],
  id_token_signing_alg_values_supported: ["RS256"],
  revocation_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
  token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"]
}

export const localDiscovery = Discovery.layerLocal(metadata)

export const options: OAuth.ClientOptions = {
  clientId: "client",
  clientAuth: ClientAuth.secretPost(Redacted.make("client-secret")),
  timeout: "1 second"
}

export const codeInput = {
  code: Redacted.make("single-use-code"),
  redirectUri: "https://app.example/callback",
  pkceVerifier: Redacted.make("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
}

export const codeGrant = Grant.authorizationCode(codeInput)

export const tokenBody = {
  access_token: "private-access",
  token_type: "Bearer",
  refresh_token: "private-refresh",
  scope: "read:user, repo",
  expires_in: 60,
  refresh_token_expires_in: 600
}

export const transport = (respond: (request: HttpClientRequest.HttpClientRequest) => Response) =>
  HttpClient.make((request) => Effect.sync(() => HttpClientResponse.fromWeb(request, respond(request))))

export const form = (request: HttpClientRequest.HttpClientRequest) => {
  assert.strictEqual(request.body._tag, "Uint8Array")
  if (request.body._tag !== "Uint8Array") throw new Error("Expected encoded form body")

  return new URLSearchParams(new TextDecoder().decode(request.body.body))
}

export const receipt = (body: Record<string, Schema.Json>, status = 200): Grant.TokenReceipt => ({
  status,
  contentType: "application/json",
  body: Redacted.make(body)
})

export const assertReason = <Tag extends OAuthError.OAuthErrorReason["_tag"]>(
  error: OAuthError.OAuthError,
  tag: Tag
): Extract<OAuthError.OAuthErrorReason, { readonly _tag: Tag }> => {
  assert.isTrue(OAuthError.isOAuthError(error))
  assert.isTrue(OAuthError.isOAuthErrorReason(error.reason))
  assert.strictEqual(error.reason._tag, tag)
  return error.reason as Extract<OAuthError.OAuthErrorReason, { readonly _tag: Tag }>
}
