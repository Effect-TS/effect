// Run only against the pinned reference source tree; see schemaBinaryReference.md.
import * as SchemaBinary from "effect/encoding/SchemaBinary"
import * as Schema from "effect/Schema"
import { deepStrictEqual, strictEqual } from "node:assert"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { wireCases } from "./schemaBinaryCases.ts"

const referenceCommit = "ddc5b589c6cb1e77b9e0ea6deaf8b9279b2d7050"
const tree = execFileSync("git", [
  "ls-tree",
  "-r",
  referenceCommit,
  "packages/effect/src",
  "packages/effect/package.json"
], { encoding: "utf8" })
for (const entry of tree.trim().split("\n")) {
  const [, , expected, path] = entry.split(/\s+/)
  const file = path.slice("packages/effect/".length)
  const source = readFileSync(new URL(`../../../${file}`, import.meta.url))
  const actual = createHash("sha1").update(`blob ${source.length}\0`).update(source).digest("hex")
  if (actual !== expected) throw new Error(`Reference generation requires ${file} from ${referenceCommit}`)
}
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
for (const { name, schema, values } of wireCases) {
  const validate = Schema.is(Schema.toType(schema))
  values.forEach((value, index) => {
    if (!validate(value)) throw new Error(`Invalid reference input: ${name}, value ${index}`)
  })
}
const cases = Object.fromEntries(wireCases.map(({ dictionary, equals, name, schema, values }) => [
  name,
  Object.fromEntries([false, true].map((fingerprint) => {
    const options = { fingerprint }
    const codec = SchemaBinary.toCodec(schema, options)
    const encode = Schema.encodeUnknownSync(codec)
    const decode = Schema.decodeUnknownSync(codec)
    const frames = values.map((value) => {
      const frame = encode(value)
      const decoded = decode(frame)
      if (equals) strictEqual(equals(decoded, value), true)
      else deepStrictEqual(decoded, value)
      return hex(frame)
    })
    const batch = hex(SchemaBinary.encodeManyUnknownSync(schema, options)(values))
    let dict
    if (dictionary) {
      const encoder = SchemaBinary.encoder(schema, { ...options, dictionary: true })
      dict = {
        frames: values.map((value) => hex(encoder.encode(value))),
        batch: hex(SchemaBinary.encoder(schema, { ...options, dictionary: true }).encodeMany(values))
      }
    }
    return [fingerprint ? "fingerprint" : "default", { frames, batch, ...(dict ? { dictionary: dict } : {}) }]
  }))
]))
process.stdout.write(JSON.stringify({ referenceCommit, cases }, null, 2) + "\n")
