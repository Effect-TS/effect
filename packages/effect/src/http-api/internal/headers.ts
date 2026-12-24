import type * as Schema from "../../Schema.ts"

type EncodedHeaders<Headers> = Headers extends Schema.Constraint ? Headers["Encoded"]
  : { readonly [K in keyof Headers]: Headers[K] extends Schema.Constraint ? Headers[K]["Encoded"] : never }

// Encoded types that admit any `StringTree`, such as `any` and `unknown`, are
// opaque, so they are allowed.
type ArrayHeaderNames<Encoded> = [Schema.StringTree] extends [Encoded] ? never
  : Encoded extends object ? {
      [K in keyof Encoded]-?: [Schema.StringTree] extends [Encoded[K]] ? never
        : [Extract<Encoded[K], ReadonlyArray<any>>] extends [never] ? never
        : K
    }[keyof Encoded]
  : never

// Distributes over `Headers` so a generic `Headers` resolves to its
// constraint's `"ok"`.
type HeadersStatus<Headers> = Headers extends unknown ?
  [ArrayHeaderNames<EncodedHeaders<Headers>>] extends [never] ? "ok" : "err"
  : never

/**
 * Rejects header schemas with fields that encode to an array.
 *
 * Public signatures reference this type, so it must not be marked as internal,
 * which would strip it from the published declarations.
 */
export type ValidateHeaders<Headers> = {
  readonly ok: unknown
  readonly err: {
    readonly "~headers must encode to a string": ArrayHeaderNames<EncodedHeaders<Headers>>
  }
}["err" extends HeadersStatus<Headers> ? "err" : "ok"]
