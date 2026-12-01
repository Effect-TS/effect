import * as Effect from "../../Effect.ts"
import * as ClientAuth from "../ClientAuth.ts"
import type { ConfigOptions } from "../OAuth.ts"

/** @internal */
export const fromConfig = Effect.fnUntraced(function*(options: ConfigOptions) {
  const clientSecret = options.clientSecret === undefined ? undefined : yield* options.clientSecret
  return {
    issuer: yield* options.issuer,
    clientId: yield* options.clientId,
    clientAuth: clientSecret === undefined ? ClientAuth.none : ClientAuth.secretBasic(clientSecret),
    transformClient: options.transformClient
  }
})
