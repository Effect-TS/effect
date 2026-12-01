import * as Duration from "../../Duration.ts"
import * as Effect from "../../Effect.ts"
import * as Option from "../../Option.ts"
import * as Redacted from "../../Redacted.ts"
import * as Schema from "../../Schema.ts"
import * as OAuthError from "../OAuthError.ts"

/** @internal */
export const invalidArgument = (description: string, cause?: unknown): OAuthError.OAuthError =>
  new OAuthError.OAuthError({
    reason: new OAuthError.InvalidArgument({ description, cause })
  })

const knownOAuthErrorCodes: ReadonlySet<string> = new Set<OAuthError.OAuthErrorCode>([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "unsupported_response_type",
  "unsupported_token_type",
  "invalid_scope",
  "invalid_target",
  "invalid_token",
  "insufficient_scope",
  "access_denied",
  "interaction_required",
  "login_required",
  "account_selection_required",
  "consent_required",
  "temporarily_unavailable",
  "server_error"
])

/** @internal */
export const normalizeOAuthErrorCode = (
  value: string
): { readonly code: OAuthError.OAuthErrorCode; readonly rawCode?: string | undefined } =>
  knownOAuthErrorCodes.has(value)
    ? { code: value as OAuthError.OAuthErrorCode }
    : { code: "other", rawCode: value }

/** @internal */
export const text = (maximum: number) => Schema.NonEmptyString.check(Schema.isMaxLength(maximum))

/** @internal */
export const integer = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))

const forbiddenJsonKeys: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"])
const maxJsonDepth = 64
const maxJsonValues = 65536

/**
 * Validates that a parsed wire JSON value is an object within depth and node
 * bounds, and optionally rejects prototype-polluting keys (`__proto__`,
 * `constructor`, `prototype`).
 *
 * @internal
 */
export const isBoundedJsonObject = (
  root: unknown,
  rejectForbiddenKeys = false
): root is Record<string, Schema.Json> => {
  if (root === null || typeof root !== "object" || Array.isArray(root)) return false

  const stack: Array<{ readonly value: object; readonly depth: number }> = [{ value: root, depth: 1 }]
  let values = 1

  while (stack.length > 0) {
    const frame = stack.pop()!
    if (Array.isArray(frame.value)) {
      values += frame.value.length
      if (values > maxJsonValues) return false
      for (const item of frame.value) {
        if (item !== null && typeof item === "object") {
          if (frame.depth + 1 > maxJsonDepth) return false
          stack.push({ value: item, depth: frame.depth + 1 })
        }
      }
    } else {
      const keys = Object.keys(frame.value)
      values += keys.length
      if (values > maxJsonValues) return false
      for (const key of keys) {
        if (rejectForbiddenKeys && forbiddenJsonKeys.has(key)) return false
        const item = (frame.value as Record<string, unknown>)[key]
        if (item !== null && typeof item === "object") {
          if (frame.depth + 1 > maxJsonDepth) return false
          stack.push({ value: item, depth: frame.depth + 1 })
        }
      }
    }
  }

  return true
}

/**
 * At most 64 nested containers and 65,536 values, including the root object.
 *
 * @internal
 */
export const JsonObject = Schema.Record(Schema.String, Schema.Json).check(
  Schema.makeFilter((value) => isBoundedJsonObject(value))
)

const isLoopbackHostname = (hostname: string): boolean =>
  hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"

const disallowedCallbackSchemes: ReadonlySet<string> = new Set([
  "javascript:",
  "data:",
  "blob:",
  "vbscript:",
  "file:",
  "about:"
])

// oxlint-disable-next-line no-control-regex -- Reject URL parser normalization of untrusted controls.
const unsafeUrlChars = /[\s\\\u0000-\u001f\u007f]/u

/** HTTPS, or HTTP on an exact loopback host for local development. */
export const isValidEndpoint = (value: string): boolean => {
  try {
    const url = new URL(value)

    return (
      (url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHostname(url.hostname))) &&
      url.username === "" &&
      url.password === "" &&
      !value.includes("#") &&
      !unsafeUrlChars.test(value)
    )
  } catch {
    return false
  }
}

/**
 * Validates an OAuth 2.1 / RFC 8252 callback URI: HTTPS, HTTP on an exact
 * loopback host, or a custom private-use URI scheme (e.g. `myapp://callback`
 * or `com.example.app:/oauth2redirect`). Bare origins and static query
 * parameters are permitted; fragments, credentials, and control characters are
 * rejected.
 *
 * @internal
 */
const isValidCallback = (value: string): boolean => {
  try {
    const url = new URL(value)

    if (
      url.username !== "" ||
      url.password !== "" ||
      value.includes("#") ||
      unsafeUrlChars.test(value)
    ) {
      return false
    }

    if (url.protocol === "https:") return true
    if (url.protocol === "http:") return isLoopbackHostname(url.hostname)

    return !disallowedCallbackSchemes.has(url.protocol)
  } catch {
    return false
  }
}

/** @internal */
export const Endpoint = text(2048).check(Schema.makeFilter(isValidEndpoint))

/** @internal */
export const endpointMatchesIssuer = (issuer: string, endpoint: string): boolean =>
  new URL(endpoint).protocol === "https:" || new URL(issuer).protocol === "http:"

/** @internal */
export const Issuer = Endpoint.check(
  Schema.makeFilter(
    (value) => !value.includes("?") && !new URL(value).pathname.includes("/.well-known/")
  )
)

/** @internal */
export const Callback = text(2048).check(Schema.makeFilter(isValidCallback))

// oxlint-disable-next-line no-control-regex -- RFC6749 scope-token permits these visible ASCII ranges.
/** @internal */
export const ScopeName = Schema.String.check(Schema.isPattern(/^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/))

/** @internal */
export const Scopes = Schema.Array(ScopeName).check(
  Schema.isMaxLength(64),
  Schema.makeFilter((values) => new Set(values).size === values.length)
)

/** @internal */
export const Resource = text(2048).check(
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value)

      return (
        // oxlint-disable-next-line no-control-regex -- Preserve exact resource identifiers.
        url.username === "" && url.password === "" && !/[\s\\#\u0000-\u001f\u007f]/u.test(value)
      )
    } catch {
      return false
    }
  })
)

/** @internal */
export const Resources = Schema.Array(Resource).check(Schema.isMaxLength(64))

/** @internal */
export const Verifier = Schema.Redacted(
  Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._~-]{43,128}$/)),
  { disallowJsonEncode: true }
)

/** @internal */
export const Challenge = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/))

/** @internal */
export const NumericDate = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: 8640000000000 })
)

/** @internal */
export const ExtraParameters = (reservedKeys: ReadonlySet<string>) =>
  Schema.Record(
    Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9._~-]{0,63}$/)),
    Schema.String.check(Schema.isMaxLength(2048))
  ).check(
    Schema.makeFilter(
      (value) =>
        Object.keys(value).length <= 16 &&
        Object.keys(value).every((key) => !reservedKeys.has(key.toLowerCase()))
    )
  )

/** @internal */
export const configuration = <S extends Schema.Constraint>(
  schema: S,
  input: unknown,
  description = "Invalid OAuth configuration or parameters"
) =>
  Schema.decodeUnknownEffect(schema)(input, { reportInput: false }).pipe(
    Effect.mapError(() => invalidArgument(description))
  )

/** @internal */
export const decode = <S extends Schema.Constraint>(
  schema: S,
  input: unknown,
  onError: () => OAuthError.OAuthError = () => invalidArgument("Invalid OAuth input")
) =>
  Schema.decodeUnknownEffect(schema)(input, { reportInput: false }).pipe(
    Effect.mapError(onError)
  )

/** @internal */
export const reveal = <A>(
  value: Redacted.Redacted<A>,
  onError: () => OAuthError.OAuthError = () => invalidArgument("Redacted OAuth value is unavailable")
) => Effect.try({ try: () => Redacted.value(value), catch: onError })

/** @internal */
export const isWellFormedUnicode = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)

    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)

      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false
    }
  }

  return true
}

/** @internal */
export const revealString = (
  value: string | Redacted.Redacted<string>,
  onUnavailable: () => OAuthError.OAuthError
): Effect.Effect<string, OAuthError.OAuthError> =>
  Redacted.isRedacted(value) ? reveal(value, onUnavailable) : Effect.succeed(value)

/** @internal */
export const Bearer = Schema.Redacted(
  text(16384).check(Schema.isPattern(/^[A-Za-z0-9._~+/-]+=*$/u)),
  { disallowJsonEncode: true }
)

/** @internal */
export const isHttpsUrl = (value: string): boolean => {
  try {
    const url = new URL(value)

    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      !value.includes("#") &&
      !unsafeUrlChars.test(value)
    )
  } catch {
    return false
  }
}

// `Duration` reads NaN as zero in every input form, and non-finite or
// overflowing object components add up to NaN. Reject them eagerly.
const hasInvalidDurationComponent = (input: Duration.Input): boolean => {
  if (typeof input === "number") return Number.isNaN(input)
  if (typeof input !== "object" || input === null || Duration.isDuration(input)) return false
  if (Array.isArray(input)) return input.some((component) => !Number.isFinite(component))

  return Object.entries(input).some(
    ([unit, component]) =>
      typeof component === "number" &&
      (!Number.isFinite(component) || !Number.isFinite(Duration.toMillis({ [unit]: component })))
  )
}

const durationFromInput = (input: Duration.Input): Option.Option<Duration.Duration> =>
  hasInvalidDurationComponent(input) ? Option.none() : Duration.fromInput(input)

const durationMillis = (input: Duration.Input): Option.Option<number> =>
  Option.map(durationFromInput(input), Duration.toMillis)

/** @internal */
export const finiteMillis = (
  name: string,
  input: Duration.Input
): Effect.Effect<number, OAuthError.OAuthError> => {
  const value = durationMillis(input)

  return Option.isSome(value) && Number.isFinite(value.value) && value.value >= 0
    ? Effect.succeed(value.value)
    : Effect.fail(invalidArgument(`${name} must be a finite, non-negative duration`))
}

/** @internal */
export const positiveFiniteMillis = (
  name: string,
  input: Duration.Input
): Effect.Effect<number, OAuthError.OAuthError> => {
  const value = durationMillis(input)

  return Option.isSome(value) && Number.isFinite(value.value) && value.value > 0
    ? Effect.succeed(value.value)
    : Effect.fail(invalidArgument(`${name} must be a finite, positive duration`))
}

/** @internal */
export const positiveMillisOrInfinity = (
  name: string,
  input: Duration.Input
): Effect.Effect<number, OAuthError.OAuthError> => {
  const value = durationMillis(input)

  return Option.isSome(value) && !Number.isNaN(value.value) && value.value > 0
    ? Effect.succeed(value.value)
    : Effect.fail(invalidArgument(`${name} must be a positive duration or Infinity`))
}

/** @internal */
export const wholeSeconds = (
  name: string,
  input: Duration.Input
): Effect.Effect<number, OAuthError.OAuthError> => {
  const duration = durationFromInput(input)

  if (Option.isNone(duration)) {
    return Effect.fail(
      invalidArgument(`${name} must be a finite, non-negative whole-second duration`)
    )
  }

  const millis = Duration.toMillis(duration.value)
  const nanos = Duration.toNanos(duration.value)

  if (
    !Number.isFinite(millis) ||
    millis < 0 ||
    Option.isNone(nanos) ||
    nanos.value < BigInt("0") ||
    nanos.value % BigInt("1000000000") !== BigInt("0")
  ) {
    return Effect.fail(
      invalidArgument(`${name} must be a finite, non-negative whole-second duration`)
    )
  }

  const seconds = millis / 1000

  return Number.isSafeInteger(seconds)
    ? Effect.succeed(seconds)
    : Effect.fail(invalidArgument(`${name} must be a finite, non-negative whole-second duration`))
}

/** @internal */
export const positiveInteger = (
  name: string,
  value: number
): Effect.Effect<number, OAuthError.OAuthError> =>
  Number.isSafeInteger(value) && value > 0
    ? Effect.succeed(value)
    : Effect.fail(invalidArgument(`${name} must be a positive integer`))
