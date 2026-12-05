// Generates the vocabulary of src/QuantitySI.ts from the SI vocabulary of the quantity-spec release vendored in
// test/fixtures/quantity-spec (spec/vocabulary/si.json), so that the module ships the specification's SI and cannot
// drift from it: test/QuantitySpec.test.ts fails while the generated block differs from this output.
//
//   node packages/effect/scripts/quantity/generate.ts        writes the block
//   node packages/effect/scripts/quantity/generate.ts --check fails if it is stale
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
export const siPath = join(pkg, "test", "fixtures", "quantity-spec", "spec", "vocabulary", "si.json")
export const targetPath = join(pkg, "src", "QuantitySI.ts")
export const begin = "  // generated from the quantity-spec SI vocabulary (scripts/quantity/generate.ts): do not edit"
export const end = "  // end of the generated vocabulary"

const key = (k: string): string => /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)
const factor = (f: number | string): string => typeof f === "number" ? String(f) : JSON.stringify(f)

/**
 * The vocabulary's entries, one dimension each, as the module writes them: the specification's units in its order,
 * but its symbols written as products (`N·m`), which are not symbols here.
 */
export interface SpecVocabulary {
  readonly vocabulary: ReadonlyArray<
    { readonly dimension: string; readonly units: ReadonlyArray<readonly [string, number | string]> }
  >
}

export const vocabularySource = (si: SpecVocabulary): string => {
  const lines: Array<string> = []
  for (const { dimension, units } of si.vocabulary) {
    const entries = units.filter(([symbol]) => !symbol.includes("·")).map(([s, f]) => `${key(s)}: ${factor(f)}`)
    if (entries.length === 0) continue
    const one = `  ${key(dimension)}: { ${entries.join(", ")} },`
    if (one.length <= 120) lines.push(one)
    else {lines.push(
        `  ${key(dimension)}: {`,
        ...entries.map((e, i) => `    ${e}${i < entries.length - 1 ? "," : ""}`),
        "  },"
      )}
  }
  // no trailing comma after the last dimension
  lines[lines.length - 1] = lines[lines.length - 1].replace(/,$/, "")
  return [begin, ...lines, end].join("\n")
}

/** The source of src/QuantitySI.ts with its generated block replaced. */
export const generated = (source: string, si: SpecVocabulary): string => {
  const i = source.indexOf(begin)
  const j = source.indexOf(end)
  if (i < 0 || j < i) throw new Error(`${targetPath}: no generated block`)
  return source.slice(0, i) + vocabularySource(si) + source.slice(j + end.length)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const source = readFileSync(targetPath, "utf8")
  const next = generated(source, JSON.parse(readFileSync(siPath, "utf8")))
  if (process.argv.includes("--check")) {
    if (next !== source) {
      console.error("src/QuantitySI.ts: the SI vocabulary is stale: run pnpm quantity-codegen")
      process.exit(1)
    }
  } else if (next !== source) writeFileSync(targetPath, next)
}
