/**
 * Password authentication for the PostgreSQL protocol: MD5, SCRAM-SHA-256 and
 * SCRAM-SHA-256-PLUS.
 *
 * Message framing lives in `PgProtocol` - SASL payloads travel as opaque
 * bytes - so this module only computes what goes inside them. Cleartext
 * authentication needs nothing from here; send the password as a
 * `PasswordMessage`.
 *
 * `SCRAM-SHA-256-PLUS` needs the `tls-server-end-point` data of the TLS
 * session, which the caller supplies because this codec does not own the
 * socket. Passwords are used as UTF-8 without
 * SASLprep normalisation, so non-ASCII passwords that require normalisation
 * are not supported. Server iteration counts above 1,000,000 are rejected
 * before password derivation.
 *
 * @stability unstable
 * @since 4.0.0
 */
import * as Data from "effect/Data"
import * as Base64 from "effect/encoding/Base64"
import * as Result from "effect/Result"
import { Buffer } from "node:buffer"
import { createHash, createHmac, pbkdf2Sync } from "node:crypto"

/**
 * Failure returned when an authentication exchange cannot be completed.
 *
 * @stability unstable
 * @category errors
 * @since 4.0.0
 */
export class AuthError extends Data.TaggedError("PgAuthError")<{
  readonly message: string
}> {}

const fail = (message: string): never => {
  throw new AuthError({ message })
}

const result = <A>(evaluate: () => A): Result.Result<A, AuthError> => {
  try {
    return Result.succeed(evaluate())
  } catch (error) {
    if (error instanceof AuthError) return Result.fail(error)
    throw error
  }
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder("utf-8", { fatal: true })
/** Bounds synchronous PBKDF2 work requested by an untrusted server. */
const maxScramIterations = 1_000_000

const bytesOf = (value: Uint8Array): Uint8Array => Uint8Array.from(value)

const sha256 = (data: Uint8Array): Uint8Array => bytesOf(createHash("sha256").update(data).digest())

const hmacSha256 = (key: Uint8Array, data: Uint8Array): Uint8Array =>
  bytesOf(createHmac("sha256", key).update(data).digest())

const xor = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  const result = new Uint8Array(left.length)
  for (let i = 0; i < left.length; i++) {
    result[i] = left[i] ^ right[i]
  }
  return result
}

const toBase64 = (bytes: Uint8Array): string => Base64.encode(bytes)

const fromBase64 = (text: string, field: string): Uint8Array => {
  const decoded = Base64.decode(text)
  if (Result.isFailure(decoded)) {
    return fail(`Invalid base64 in SCRAM attribute "${field}"`)
  }
  return decoded.success
}

const decodeUtf8 = (bytes: Uint8Array, what: string): string => {
  try {
    return textDecoder.decode(bytes)
  } catch {
    return fail(`Invalid UTF-8 in ${what}`)
  }
}

/**
 * Computes the password string for an `AuthenticationMD5Password` challenge:
 * `"md5" + md5(md5(password + user) + salt)`. Send the result verbatim as a
 * `PasswordMessage`.
 *
 * @category MD5
 * @since 4.0.0
 */
const md5PasswordUnsafe = (options: {
  readonly user: string
  readonly password: string
  readonly salt: Uint8Array
}): string => {
  if (options.salt.length !== 4) {
    return fail(`PostgreSQL MD5 salt must be exactly 4 bytes, received ${options.salt.length}`)
  }
  const inner = createHash("md5").update(textEncoder.encode(options.password + options.user)).digest("hex")
  const outer = createHash("md5").update(textEncoder.encode(inner)).update(options.salt).digest("hex")
  return `md5${outer}`
}

/**
 * Computes the legacy PostgreSQL MD5 password response.
 *
 * @stability unstable
 * @category authentication
 * @since 4.0.0
 */
export const md5Password = (options: {
  readonly user: string
  readonly password: string
  readonly salt: Uint8Array
}): Result.Result<string, AuthError> => result(() => md5PasswordUnsafe(options))

/**
 * The SASL mechanism for SCRAM without channel binding.
 *
 * @stability unstable
 * @category SCRAM
 * @since 4.0.0
 */
export const SCRAM_SHA_256 = "SCRAM-SHA-256"

/**
 * The SASL mechanism for SCRAM bound to the server's TLS certificate.
 *
 * @stability unstable
 * @category SCRAM
 * @since 4.2.3
 */
export const SCRAM_SHA_256_PLUS = "SCRAM-SHA-256-PLUS"

/**
 * State after the client's first message, awaiting the server's challenge.
 *
 * @stability unstable
 * @category SCRAM
 * @since 4.0.0
 */
export interface ScramFirst {
  readonly _tag: "ScramFirst"
  readonly password: string
  readonly clientNonce: string
  readonly clientFirstMessageBare: string
  /**
   * The `c=` attribute: base64 of the GS2 header and any channel binding data.
   * Defaults to `"biws"`, the encoding of `n,,` (no channel binding).
   */
  readonly channelBinding?: string | undefined
}

/**
 * State after the client's final message, awaiting the server signature.
 *
 * @stability unstable
 * @category SCRAM
 * @since 4.0.0
 */
export interface ScramFinal {
  readonly _tag: "ScramFinal"
  readonly serverSignature: Uint8Array
}

/**
 * Derived SCRAM-SHA-256 salted password paired with the server salt and
 * iteration count that produced it.
 *
 * @stability unstable
 * @category SCRAM
 * @since 4.0.0
 */
export interface ScramSaltedPassword {
  readonly salt: string
  readonly iterations: number
  readonly bytes: Uint8Array
}

/**
 * The SCRAM exchange state.
 *
 * @stability unstable
 * @category SCRAM
 * @since 4.0.0
 */
export type ScramState = ScramFirst | ScramFinal

const parseAttributes = (message: string): Map<string, string> => {
  const attributes = new Map<string, string>()
  for (const part of message.split(",")) {
    const separator = part.indexOf("=")
    if (separator < 1) {
      return fail(`Malformed SCRAM attribute: "${part}"`)
    }
    const key = part.slice(0, separator)
    if (attributes.has(key)) {
      return fail(`Duplicate SCRAM attribute "${key}"`)
    }
    attributes.set(key, part.slice(separator + 1))
  }
  return attributes
}

const attribute = (attributes: Map<string, string>, key: string): string =>
  attributes.get(key) ?? fail(`Missing SCRAM attribute "${key}"`)

/**
 * Starts a SCRAM-SHA-256 exchange. The `nonce` must be a fresh, random,
 * printable ASCII string chosen by the caller; this module never generates
 * randomness.
 *
 * The successful result contains the `initialResponse` bytes for a
 * `SASLInitialResponse` message.
 *
 * @category SCRAM
 * @since 4.0.0
 */
const scramInitUnsafe = (options: {
  readonly password: string
  readonly nonce: string
  readonly channelBinding?: Uint8Array | "not-offered" | undefined
}): { readonly state: ScramFirst; readonly response: Uint8Array } => {
  if (!/^[\x21-\x2b\x2d-\x7e]+$/.test(options.nonce)) {
    return fail("SCRAM nonce must contain only printable ASCII characters other than comma")
  }
  const clientFirstMessageBare = `n=,r=${options.nonce}`
  const binding = options.channelBinding
  const gs2Header = binding === undefined ? "n,," : binding === "not-offered" ? "y,," : "p=tls-server-end-point,,"
  const header = textEncoder.encode(gs2Header)
  return {
    state: {
      _tag: "ScramFirst",
      password: options.password,
      clientNonce: options.nonce,
      clientFirstMessageBare,
      channelBinding: toBase64(binding instanceof Uint8Array ? Buffer.concat([header, binding]) : header)
    },
    response: textEncoder.encode(gs2Header + clientFirstMessageBare)
  }
}

/**
 * Creates the first SCRAM client message.
 *
 * **Details**
 *
 * `channelBinding` selects how the exchange treats the TLS session:
 *
 * - `tls-server-end-point` bytes bind the login to the server's certificate.
 *   Send the response with mechanism `SCRAM_SHA_256_PLUS`.
 * - `"not-offered"` tells the server that the client supports channel binding
 *   but was not offered it, so a server that did offer it detects the downgrade.
 *   Send the response with mechanism `SCRAM_SHA_256`.
 * - When omitted, the client does not support channel binding. Send the response
 *   with mechanism `SCRAM_SHA_256`.
 *
 * @stability unstable
 * @category SCRAM
 * @since 4.0.0
 */
export const scramInit = (options: {
  readonly password: string
  readonly nonce: string
  readonly channelBinding?: Uint8Array | "not-offered" | undefined
}): Result.Result<{ readonly state: ScramFirst; readonly response: Uint8Array }, AuthError> =>
  result(() => scramInitUnsafe(options))

/**
 * Answers an `AuthenticationSASLContinue` challenge.
 *
 * The successful result contains the payload bytes for a `SASLResponse`
 * message.
 *
 * @category SCRAM
 * @since 4.0.0
 */
const scramContinueUnsafe = (
  state: ScramFirst,
  challenge: Uint8Array,
  cached?: ScramSaltedPassword | undefined
): {
  readonly state: ScramFinal
  readonly response: Uint8Array
  readonly saltedPassword: ScramSaltedPassword
} => {
  const serverFirstMessage = decodeUtf8(challenge, "the SCRAM server-first-message")
  const attributes = parseAttributes(serverFirstMessage)
  const nonce = attribute(attributes, "r")
  if (!nonce.startsWith(state.clientNonce) || nonce.length === state.clientNonce.length) {
    return fail("SCRAM server nonce does not extend the client nonce")
  }
  const saltText = attribute(attributes, "s")
  if (saltText.length === 0) {
    return fail("SCRAM salt must not be empty")
  }
  const salt = fromBase64(saltText, "s")
  const iterationText = attribute(attributes, "i")
  const iterations = Number(iterationText)
  if (
    !/^[1-9]\d*$/.test(iterationText) ||
    !Number.isSafeInteger(iterations) ||
    iterations > maxScramIterations
  ) {
    return fail(`Invalid SCRAM iteration count: ${iterationText}`)
  }

  const saltedPassword: ScramSaltedPassword = cached !== undefined &&
      cached.salt === saltText &&
      cached.iterations === iterations
    ? cached
    : {
      salt: saltText,
      iterations,
      bytes: bytesOf(pbkdf2Sync(textEncoder.encode(state.password), salt, iterations, 32, "sha256"))
    }
  const clientKey = hmacSha256(saltedPassword.bytes, textEncoder.encode("Client Key"))
  const storedKey = sha256(clientKey)
  const clientFinalMessageWithoutProof = `c=${state.channelBinding ?? "biws"},r=${nonce}`
  const authMessage = textEncoder.encode(
    `${state.clientFirstMessageBare},${serverFirstMessage},${clientFinalMessageWithoutProof}`
  )
  const clientProof = xor(clientKey, hmacSha256(storedKey, authMessage))
  const serverKey = hmacSha256(saltedPassword.bytes, textEncoder.encode("Server Key"))

  return {
    state: {
      _tag: "ScramFinal",
      serverSignature: hmacSha256(serverKey, authMessage)
    },
    response: textEncoder.encode(`${clientFinalMessageWithoutProof},p=${toBase64(clientProof)}`),
    saltedPassword
  }
}

/**
 * Processes the server's SCRAM challenge and creates the client proof.
 *
 * **Details**
 *
 * Reuses `saltedPassword` when its base64 salt and iteration count match the
 * server's challenge; otherwise derives a new value with PBKDF2. Returns the
 * salted password used for this exchange.
 *
 * Any supplied `saltedPassword` must be derived from `state.password`.
 * This function checks only the salt and iteration count, not the password.
 *
 * @stability unstable
 * @category SCRAM
 * @since 4.0.0
 */
export const scramContinue = (
  state: ScramFirst,
  challenge: Uint8Array,
  saltedPassword?: ScramSaltedPassword | undefined
): Result.Result<
  {
    readonly state: ScramFinal
    readonly response: Uint8Array
    readonly saltedPassword: ScramSaltedPassword
  },
  AuthError
> => result(() => scramContinueUnsafe(state, challenge, saltedPassword))

/**
 * Verifies the server signature carried by `AuthenticationSASLFinal`. Returns
 * `Result.void` on success and an `AuthError` failure when the server could
 * not prove that it knows the stored key.
 *
 * @category SCRAM
 * @since 4.0.0
 */
const scramFinishUnsafe = (state: ScramFinal, challenge: Uint8Array): void => {
  const attributes = parseAttributes(decodeUtf8(challenge, "the SCRAM server-final-message"))
  const error = attributes.get("e")
  if (error !== undefined) {
    fail(`SCRAM authentication failed: ${error}`)
  }
  const signature = fromBase64(attribute(attributes, "v"), "v")
  if (toBase64(state.serverSignature) !== toBase64(signature)) {
    fail("SCRAM server signature mismatch")
  }
}

/**
 * Verifies the server's final SCRAM message.
 *
 * @stability unstable
 * @category SCRAM
 * @since 4.0.0
 */
export const scramFinish = (
  state: ScramFinal,
  challenge: Uint8Array
): Result.Result<void, AuthError> => result(() => scramFinishUnsafe(state, challenge))
