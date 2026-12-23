import type * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import type * as Types from "../../Types.ts"

type EncodedHeaders<Headers> = Headers extends Schema.Constraint ? Headers["Encoded"]
  : { readonly [K in keyof Headers]: Headers[K] extends Schema.Constraint ? Headers[K]["Encoded"] : never }

// Encoded types that admit any `StringTree`, such as `any` and `unknown`, are
// opaque, so they are left to the runtime check.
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
export type ValidateHeaders<Headers> = [Headers] extends [never] ? unknown
  : {
    readonly ok: unknown
    readonly err: {
      readonly "~headers must encode to a string": ArrayHeaderNames<EncodedHeaders<Types.NoInfer<Headers>>>
    }
  }["err" extends HeadersStatus<Headers> ? "err" : "ok"]

/**
 * Throws when a header encodes to an array or object. Headers are flat strings
 * on the wire, so neither can be decoded again.
 *
 * @internal
 */
export function assertHeaders(owner: string, kind: "request" | "response", schema: Schema.Constraint | undefined) {
  if (schema === undefined) return
  const names = new Set<string>()
  collectStructuralHeaders(SchemaAST.toEncoded(schema.ast), names)
  if (names.size === 0) return
  throw new Error(
    `${owner}: ${kind} ${names.size === 1 ? "header" : "headers"} ${
      Array.from(names, (name) => `"${name}"`).join(", ")
    } must encode to a string. Use an explicit string codec, such as Schema.fromJsonString`
  )
}

function collectStructuralHeaders(ast: SchemaAST.AST, names: Set<string>): void {
  if (SchemaAST.isUnion(ast)) {
    ast.types.forEach((type) => collectStructuralHeaders(type, names))
  } else if (SchemaAST.isObjects(ast)) {
    for (const ps of ast.propertySignatures) {
      if (isStructural(ps.type)) names.add(String(ps.name))
    }
    for (const is of ast.indexSignatures) {
      if (isStructural(is.type)) names.add("[string]")
    }
  }
}

// Suspended schemas are not forced, because they may reference declarations
// that are not initialized yet.
function isStructural(ast: SchemaAST.AST): boolean {
  return SchemaAST.isArrays(ast) || SchemaAST.isObjects(ast) ||
    (SchemaAST.isUnion(ast) && ast.types.some(isStructural))
}
