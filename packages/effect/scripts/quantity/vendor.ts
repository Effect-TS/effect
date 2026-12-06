// Vendors a quantity-spec release into test/fixtures/quantity-spec: the suite of this module's profile (quantity-ts),
// the specification's vocabulary, codecs and properties, and the profile, from the release's tag; pin.json records the version
// and the suite's SHA-256 as the release's SHA256SUMS states it, which test/QuantitySpec.test.ts checks. Then run
// generate.ts, since the SI vocabulary of src/QuantitySI.ts is generated from the vendored one.
//
//   node packages/effect/scripts/quantity/vendor.ts 0.7.0
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"

const version = process.argv[2]
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error("usage: vendor.ts <version>, as 0.7.0")
  process.exit(2)
}
const repository = "https://github.com/LesCommitters/quantity-spec"
const profile = "quantity-ts"
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures", "quantity-spec")

const fetchBytes = async (url: string): Promise<Buffer> => {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

const suite = await fetchBytes(`${repository}/releases/download/v${version}/${profile}.jsonl.gz`)
const sums = (await fetchBytes(`${repository}/releases/download/v${version}/SHA256SUMS`)).toString("utf8")
const stated = sums.split("\n").map((l) => l.split(/\s+/)).find(([, name]) => name === `${profile}.jsonl`)?.[0]
const sha256 = createHash("sha256").update(gunzipSync(suite)).digest("hex")
if (stated !== sha256) throw new Error(`the suite's SHA-256 ${sha256} is not the release's ${stated}`)

// the specification's files at the release's tag
const work = mkdtempSync(join(tmpdir(), "quantity-spec-"))
writeFileSync(join(work, "src.tar.gz"), await fetchBytes(`${repository}/archive/refs/tags/v${version}.tar.gz`))
execFileSync("tar", ["-xzf", join(work, "src.tar.gz"), "-C", work, "--strip-components", "1"])

// the release's files replaced; the triaged disagreements (disagreements.txt) kept
rmSync(join(fixtures, "spec"), { recursive: true, force: true })
mkdirSync(join(fixtures, "spec", "vocabulary"), { recursive: true })
for (const f of readdirSync(join(work, "spec", "vocabulary"))) {
  if (f.endsWith(".json")) cpSync(join(work, "spec", "vocabulary", f), join(fixtures, "spec", "vocabulary", f))
}
cpSync(join(work, "spec", "codecs.json"), join(fixtures, "spec", "codecs.json"))
cpSync(join(work, "spec", "properties.json"), join(fixtures, "spec", "properties.json"))
cpSync(join(work, "profiles", `${profile}.json`), join(fixtures, "profile.json"))
writeFileSync(join(fixtures, `${profile}.jsonl.gz`), suite)
writeFileSync(join(fixtures, "pin.json"), JSON.stringify({ version, profile, sha256 }, null, 2) + "\n")
rmSync(work, { recursive: true, force: true })
console.log(`vendored quantity-spec ${version} (${profile}, ${sha256.slice(0, 12)}): now run generate.ts`)
