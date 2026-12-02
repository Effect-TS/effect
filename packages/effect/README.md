# effect

Effect is a library for building robust, maintainable, type-safe, and production grade applications in TypeScript.

The `effect` package is the core of the framework. It provides primitives for managing side effects, errors, concurrency, resources, and structured data, alongside a rich standard library.

> **Effect 4.x is a long-term support (LTS) release**, with at least three years of bug and security fixes. If you are upgrading from Effect 3.x, follow the [migration guide](https://github.com/Effect-TS/effect/blob/main/MIGRATION.md).

## Installation

```sh
npm install effect
```

## Requirements

- **TypeScript 5.9 or newer.** TypeScript 7 is recommended for the best performance and compatibility with [Effect's TypeScript tooling](https://github.com/Effect-TS/tsgo#installation).
- **Node.js 22.19 or newer** when running Effect on Node.js.
- **Strict type-checking:** the `strict` flag must be enabled in your `tsconfig.json`:

  ```json
  {
    "compilerOptions": {
      "strict": true
    }
  }
  ```

## Links

- [Website](https://effect.website): documentation, guides, and news.
- [Reference](https://effect.website/docs/v4/api/effect): API documentation for this package.
- [Discord](https://discord.gg/effect-ts): ask questions, share what you're building, and talk to the core team.
- [Community](https://effect.website/community-hub): meetups and events, or bring Effect to your own.
- [Issues](https://github.com/Effect-TS/effect/issues): bug reports and feature requests.

## Let's talk

Whether your team is considering Effect, rolling it out, or already running it in production, we'd love to hear from you: what you're building, what works, and what you need from Effect next.

- **Talk to the maintainers.** Introduce your team on [Discord](https://discord.gg/effect-ts) or email [contact@effectful.co](mailto:contact@effectful.co). We're happy to connect privately on Slack or Discord for feedback and help with adoption.
- **Production support.** We're exploring how to better support teams running Effect in production. If your organization has specific support needs, let's discuss them.
- **Adoption help.** Our [adoption partners](https://effect.website/adoption-partners) offer implementation, consulting, team extension, training, and commercial support.

## Overview

The `effect` package is a collection of modules. Some of the core ones:

| Module   | Description                                                                                                                |
| -------- | -------------------------------------------------------------------------------------------------------------------------- |
| Effect   | The core abstraction for managing side effects, concurrency, and error handling in a structured way.                       |
| Context  | A lightweight dependency injection mechanism that enables passing services through computations without direct references. |
| Layer    | A system for managing dependencies, allowing for modular and composable resource allocation.                               |
| Fiber    | Lightweight virtual threads with resource-safe cancellation capabilities, enabling many features in Effect.                |
| Stream   | A powerful abstraction for handling asynchronous, event-driven data processing.                                            |
| Schedule | A module for defining retry and repeat policies with composable schedules.                                                 |
| Scope    | Manages the lifecycle of resources, ensuring proper acquisition and release.                                               |
| Schema   | A powerful library for defining, validating, and transforming structured data with type-safe encoding and decoding.        |

In v4, functionality that previously lived in separate packages ships inside `effect` under the `effect/*` namespaces, including `http`, `http-api`, `rpc`, `cluster`, `workflow`, `cli`, `ai`, `sql`, and `reactivity`.

## JOSE

`effect/jose` provides unstable APIs for algorithm-bound JWKs, compact JWS and JWE, schema-typed signed and encrypted JWTs, and local or remote JWKS resolution, built on `effect/crypto`. Signatures use HS256/384/512, RS256/384/512, PS256/384/512, ES256/384/512 (P-256/P-384/P-521), or EdDSA (Ed25519); encryption uses `dir` with `A256GCM`. `Jwk` also generates symmetric keys, computes JWK thumbprints and thumbprint URIs, and imports and exports SPKI and PKCS#8 keys in DER or PEM form.

Apply an application-specific limit to untrusted token lengths before verification, decryption, or unverified decoding. These APIs decode tokens in memory and do not impose a global token-size limit.

```ts
import { Effect, Layer, Schema } from "effect"
import { Mac, SecureRandom, Signature } from "effect/crypto"
import { Jwk, Jwt } from "effect/jose"

const Claims = Schema.Struct({ sub: Schema.String })

const program = Effect.gen(function*() {
  const pair = yield* Jwk.generateKeyPair({ algorithm: "ES256", kid: "signing-key" })
  const signingKey = yield* Jwk.importPrivate(pair.privateKey, "ES256")
  const verificationKey = yield* Jwk.importPublic(pair.publicKey, "ES256")
  const token = yield* Jwt.sign(Claims, { sub: "user_1" }, signingKey, { typ: "JWT" })
  return yield* Jwt.verify(Claims, token, verificationKey, { typ: "JWT" })
}).pipe(
  Effect.provide(
    Layer.mergeAll(Mac.layerWebCrypto, Signature.layerWebCrypto).pipe(Layer.provide(SecureRandom.layerWebCrypto))
  )
)
```

For encrypted JWTs, use `Jwt.encrypt` and `Jwt.decrypt`. Both `Jwe.decrypt` and `Jwt.decrypt` accept effectful key resolvers for key rotation; resolver headers are unauthenticated and must be used only to select a key.

See [third-party notices](THIRD_PARTY_NOTICES.md) for test attribution.

## OAuth and OpenID Connect

`effect/oauth` provides unstable OAuth 2.1 and OpenID Connect clients, built on `effect/http`, `effect/crypto`, and `effect/jose`. `OAuth.Client` builds authorization requests with PKCE, checks callbacks, and sends token and revocation requests. `Oidc.Client` adds ID token verification and UserInfo. `ClientAuth` authenticates the client, `Dpop` signs RFC 9449 sender-constrained token proofs, and every failure is an `OAuthError`.

Applications own callback routes, transaction and token storage, and sessions. Server metadata is discovered from the `issuer` on first use, or passed as `server`. For several providers, build one client per provider with `OAuth.make` or `Oidc.make`.

```ts
import { Layer, Redacted } from "effect"
import { Digest, SecureRandom, Signature } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { ClientAuth, type OAuth, Oidc } from "effect/oauth"

const OidcLive = Oidc.layer({
  issuer: "https://issuer.example",
  clientId: "client-id",
  clientAuth: ClientAuth.secretBasic(Redacted.make("client-secret"))
}).pipe(
  Layer.provide(
    Layer.mergeAll(FetchHttpClient.layer, Digest.layerWebCrypto, Signature.layerWebCrypto).pipe(
      Layer.provideMerge(SecureRandom.layerWebCrypto)
    )
  )
)

// Redirect the user to `url` and keep `transaction` until the callback arrives.
const start = Oidc.Client.use((client) =>
  client.authorize({ redirectUri: "https://app.example/callback", scopes: ["profile"] })
)

const finish = (callbackUrl: string, transaction: OAuth.Transaction) =>
  Oidc.Client.use((client) => client.callback(transaction, callbackUrl))
```

Token, refresh, and revocation requests never follow redirects, so they need an `HttpClient` that can turn redirects off. This includes public clients using `ClientAuth.none`, because the code exchange sends the PKCE verifier. Fetch, undici, and `node:http` can. `BrowserHttpClient.layerXMLHttpRequest`, `NativeHttpClient.layer`, and React Native's built-in fetch cannot, so these requests fail before sending. Building the authorization URL does not require disabling redirects.

On React Native, requests with redirects disabled reject the global fetch, which may wrap the built-in implementation. Provide a fetch that supports `redirect: "manual"`, such as `expo/fetch`, explicitly. Use this `HttpLive` layer in place of `FetchHttpClient.layer` in the example above:

```ts
import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { fetch } from "expo/fetch"

const HttpLive = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch as typeof globalThis.fetch))
)
```
