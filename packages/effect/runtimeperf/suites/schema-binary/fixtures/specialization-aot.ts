import * as SchemaBinary from "effect/encoding/SchemaBinary"
import * as Schema from "effect/Schema"
import * as SchemaAST from "effect/SchemaAST"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const codec = SchemaBinary.toCodec(Schema.Struct({ age: Schema.Number, name: Schema.String }))
const parent = Schema.Struct({ payload: codec })
const asts = [SchemaAST.flip(parent.ast), parent.ast]

if (process.argv[2] === "--generate") {
  const AOT = await import("effect/schema/SchemaAOTCompiler")
  process.stdout.write(AOT.compile(asts.map((ast) => ({ ast, operations: ["decode"] }))))
} else {
  // Generate in a separate process; only the static module is installed here.
  const directory = mkdtempSync(fileURLToPath(new URL("./.aot-", import.meta.url)))
  try {
    const source = execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--generate"], { encoding: "utf8" })
    const file = join(directory, "generated.mjs")
    writeFileSync(file, source)
    const generated = await import(pathToFileURL(file).href)
    generated.install(asts)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

export const aotParent = () => {
  const encode = Schema.encodeUnknownSync(parent)
  const inputs = Array.from({ length: 16 }, (_, i) => ({ payload: { age: i + 42, name: `person-${i}` } }))
  const expected = inputs.map((input) => ({ payload: encode(input).payload.slice() }))
  inputs.forEach((input, i) => assert.deepStrictEqual(Schema.decodeUnknownSync(parent)(expected[i]), input))
  let index = 0
  return {
    run: () => encode(inputs[index++ & 15]),
    validate: (value: unknown) => assert.deepStrictEqual(value, expected[(index - 1) & 15])
  }
}

export const aotParentDecode = () => {
  const encode = Schema.encodeUnknownSync(parent)
  const decode = Schema.decodeUnknownSync(parent)
  const expected = Array.from({ length: 16 }, (_, i) => ({ payload: { age: i + 42, name: `person-${i}` } }))
  const inputs = expected.map((value) => ({ payload: encode(value).payload.slice() }))
  inputs.forEach((input, i) => assert.deepStrictEqual(decode(input), expected[i]))
  let index = 0
  return {
    run: () => decode(inputs[index++ & 15]),
    validate: (value: unknown) => assert.deepStrictEqual(value, expected[(index - 1) & 15])
  }
}
