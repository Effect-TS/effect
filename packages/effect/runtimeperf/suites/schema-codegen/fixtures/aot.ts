import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { roots } from "./cases.ts"

const prepared = process.env.EFFECT_RUNTIMEPERF_PREPARED
if (prepared !== undefined) {
  const generated = await import(pathToFileURL(prepared).href)
  generated.install(roots)
} else {
  const directory = mkdtempSync(fileURLToPath(new URL("./.aot-", import.meta.url)))
  try {
    const file = join(directory, "generated.mjs")
    execFileSync(process.execPath, [fileURLToPath(new URL("./generate.mts", import.meta.url)), file])
    const generated = await import(pathToFileURL(file).href)
    generated.install(roots)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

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
