import type * as Schema from "../../Schema.ts"
import * as SchemaAST from "../../SchemaAST.ts"
import * as SchemaTransformation from "../../SchemaTransformation.ts"

/**
 * Allows array headers to decode from a comma-separated value.
 *
 * Apply it only where headers are decoded, so OpenAPI still documents an array.
 *
 * @internal
 */
export function toCodecArrayFromHeader(schema: Schema.Top): Schema.Top {
  return schema.rebuild(headersFromStrings(schema.ast))
}

const arrayFromString = SchemaTransformation.transform<ReadonlyArray<string>, string>({
  decode: (value) => value.split(",").map((item) => item.trim()).filter((item) => item !== ""),
  encode: (items) => items.join(", ")
})

const headerFromString = (ast: SchemaAST.AST): SchemaAST.AST => {
  const encoded = SchemaAST.toEncoded(ast)
  if (encoded._tag !== "Arrays") return ast
  const wire = SchemaAST.isOptional(encoded) ? SchemaAST.optionalKey(SchemaAST.string) : SchemaAST.string
  return SchemaAST.decodeTo(wire, ast, arrayFromString)
}

const headersFromStrings = SchemaAST.applyToSelfOrLastLinkEncodingIdempotent((ast) => {
  if (ast._tag === "Union" || ast._tag === "Suspend") return ast.recur(headersFromStrings)
  return ast._tag === "Objects" ? ast.recur(headerFromString) : ast
})
