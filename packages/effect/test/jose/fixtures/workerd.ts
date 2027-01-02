import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import { Jwks } from "effect/jose"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import type * as Scope from "effect/Scope"
import { es256PublicJwk } from "../utils.ts"

let requests = 0
let onRequest: (() => void) | undefined
const fetch: any = async () => {
  requests++
  onRequest?.()
  await new Promise((resolve) => setTimeout(resolve, 300))
  return Response.json({ keys: [es256PublicJwk] })
}

let scope: Scope.Scope
const finalizers = () => scope.state._tag === "Open" ? scope.state.finalizers?.size ?? 1 : 0

// The isolate, and so this key set, is shared by every request
const runtime = ManagedRuntime.make(
  Layer.effect(
    Jwks.Jwks,
    Effect.gen(function*() {
      scope = yield* Effect.scope
      return yield* Jwks.makeRemote({ url: "https://issuer.example/keys", timeToLive: 1 })
    })
  ).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))
  )
)

const resolve = () => runtime.runPromiseExit(Jwks.Jwks.use((jwks) => jwks.resolve({ algorithm: "ES256" })))

export default {
  async fetch(request: Request): Promise<Response> {
    switch (new URL(request.url).pathname) {
      case "/build":
        await runtime.context()
        return new Response("built")
      case "/abandon":
        // Responds while its fetch is in flight, which ends the work it started
        await new Promise<void>((started) => {
          onRequest = started
          void resolve()
        })
        return new Response("abandoned")
      case "/requests":
        return Response.json(requests)
      case "/finalizers":
        return Response.json(finalizers())
    }
    const exit = await resolve()
    return new Response(Exit.isSuccess(exit) ? "resolved" : String(exit.cause))
  }
}
