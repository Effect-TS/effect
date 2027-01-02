import type { Redacted } from "effect"
import { Effect, Schema } from "effect"
import type { Digest, SecureRandom } from "effect/crypto"
import type { SoapClientError, SoapTransport } from "effect/soap"
import { Soap, SoapClient, SoapMiddleware, SoapService, WsSecurity } from "effect/soap"
import { describe, expect, it } from "tstyche"

class AuthError extends Schema.TaggedError<AuthError>()("AuthError", {}) {}

class Auth extends SoapMiddleware.Service<Auth, { error: AuthError }>()("test/Auth") {}

const Ping = Soap.operation("Ping", { input: Schema.Struct({}).pipe(Soap.element("urn:t", "Ping")) })

declare const password: Redacted.Redacted<string>

describe("SoapService", () => {
  it("applies service middleware to operations added before and after it", () => {
    const before = SoapService.make("S").add(Ping).middleware(Auth)
    const after = SoapService.make("S").middleware(Auth).add(Ping)
    for (const service of [before, after]) {
      const make = SoapClient.make(service)
      expect<Effect.Services<typeof make>>().type.toBe<SoapTransport.SoapTransport | Auth>()
      const call = Effect.flatMap(make, (client) => client.Ping({}))
      expect<Effect.Error<typeof call>>().type.toBe<SoapClientError.SoapClientError | AuthError>()
    }
  })
})

describe("WsSecurity", () => {
  it("requires services by password type and nonce", () => {
    const text = WsSecurity.usernameToken({ username: "a", password })
    expect<Effect.Services<typeof text>>().type.toBe<never>()

    const nonce = WsSecurity.usernameToken({ username: "a", password, nonce: true })
    expect<Effect.Services<typeof nonce>>().type.toBe<SecureRandom.SecureRandom>()

    const digest = WsSecurity.usernameToken({ username: "a", password, passwordType: "PasswordDigest" })
    expect<Effect.Services<typeof digest>>().type.toBe<Digest.Digest | SecureRandom.SecureRandom>()
  })

  it("requires every service when the options are not known statically", () => {
    const widened = (options: WsSecurity.UsernameTokenOptions) => WsSecurity.usernameToken(options)
    expect<Effect.Services<ReturnType<typeof widened>>>().type.toBe<Digest.Digest | SecureRandom.SecureRandom>()

    const passwordType: "PasswordText" | "PasswordDigest" = Math.random() > 0.5 ? "PasswordText" : "PasswordDigest"
    const union = WsSecurity.usernameToken({ username: "a", password, passwordType, nonce: true })
    expect<Effect.Services<typeof union>>().type.toBe<Digest.Digest | SecureRandom.SecureRandom>()
  })
})
