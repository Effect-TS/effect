import { enable } from "effect/schema/SchemaJITCompiler"
import { roots } from "./cases.ts"

for (const ast of roots) enable(ast)

export {
  customIs,
  largeEnumDecode,
  largeEnumIs,
  largeLiteralsDecode,
  largeLiteralsIs,
  lengthDecode,
  lengthIs,
  literalsDecode,
  literalsIs,
  nullableDecode,
  nullableIs,
  numericDecode,
  numericInvalidDecode,
  numericInvalidIs,
  numericIs,
  optionalFirstDecode,
  patternDecode,
  patternIs,
  prefixDecode,
  prefixLargeDecode,
  recordLargeDecode,
  recordLargeIs,
  recordSmallIs,
  smallEnumDecode,
  smallEnumIs,
  upperBoundsDecode,
  upperBoundsIs
} from "./cases.ts"
