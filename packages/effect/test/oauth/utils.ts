import { assert } from "@effect/vitest"
import { Digest, SecureRandom, Signature } from "effect/crypto"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import { OAuthError } from "effect/oauth"

export const issuer = "https://issuer.example"

export const server = {
  issuer,
  authorization_endpoint: `${issuer}/authorize`,
  token_endpoint: `${issuer}/token`,
  revocation_endpoint: `${issuer}/revoke`,
  userinfo_endpoint: `${issuer}/userinfo`,
  jwks_uri: `${issuer}/jwks`
}

export const cryptoLayer = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto)
)

/**
 * An `HttpClient` that answers with `respond` and records each request.
 */
export const stubHttp = (respond: (request: HttpClientRequest.HttpClientRequest) => Response) => {
  const requests: Array<HttpClientRequest.HttpClientRequest> = []
  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push(request)
        return HttpClientResponse.fromWeb(request, respond(request))
      })
    )
  )
  return { requests, layer }
}

export const form = (request: HttpClientRequest.HttpClientRequest): Record<string, string> => {
  if (request.body._tag !== "Uint8Array") throw new Error("Expected a form body")
  return Object.fromEntries(new URLSearchParams(new TextDecoder().decode(request.body.body)))
}

export const failureReason = <A, R>(effect: Effect.Effect<A, OAuthError.OAuthError, R>) =>
  Effect.map(Effect.flip(effect), (error) => {
    assert.isTrue(OAuthError.isOAuthError(error))
    return error.reason
  })
