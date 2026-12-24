// Proves modules, but not again what was proved before.
//
// A module is the same as before when its text is, the text of all modules it builds on, the checker
// and z3. Only what is proved is remembered, so what is not is always tried again.
import { createHash } from "node:crypto"
import { globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { closePool, proveApart } from "./pool.ts"
import type { Proof } from "./prove.ts"
import { z3 } from "./z3.ts"

export interface Result extends Proof {
  /** It was proved before. */
  readonly known: boolean
}

const checker = fileURLToPath(new URL(".", import.meta.url))
const directory = fileURLToPath(new URL("../../node_modules/.cache/proofs/", import.meta.url))

function hash(texts: Iterable<readonly [name: string, text: string]>): string {
  const hash = createHash("sha256")
  // With the lengths, so that no two lists of texts are written the same.
  for (const [name, text] of texts) hash.update(name + " " + text.length + "\n" + text)
  return hash.digest("hex")
}

/** The module and all it builds on, of the modules there are. */
export function parts(name: string, modules: ReadonlyMap<string, string>): Map<string, string> {
  const found = new Map<string, string>()
  const visit = (name: string) => {
    const text = modules.get(name)
    if (text === undefined || found.has(name)) return
    found.set(name, text)
    for (const [, names] of text.matchAll(/^EXTENDS (.*)$/gm)) for (const name of names!.split(/,\s*/)) visit(name)
    for (const [, name] of text.matchAll(/\bINSTANCE\s+(\w+)/g)) visit(name!)
  }
  visit(name)
  return found
}

function read(name: string): { readonly key: string; readonly proof: Proof } | undefined {
  try {
    return JSON.parse(readFileSync(directory + name + ".json", "utf8"))
  } catch {
    return undefined
  }
}

/** Proves each module, given with all it builds on. With `again`, also what was proved before. */
export async function proveAll(
  jobs: ReadonlyMap<string, ReadonlyMap<string, string>>,
  again: boolean
): Promise<Array<Result>> {
  const files = globSync("**/*.{ts,tla}", { cwd: checker }).sort()
  const tools = hash([["z3", z3().version], ...files.map((f) => [f, readFileSync(checker + f, "utf8")] as const)])
  mkdirSync(directory, { recursive: true })
  const results = await Promise.all([...jobs].map(async ([name, modules]): Promise<Result> => {
    // The checker gets no other modules, so nothing else can matter.
    const key = hash([["tools", tools], ...modules])
    const before = again ? undefined : read(name)
    if (before?.key === key) return { ...before.proof, known: true }
    const proof = await proveApart({ source: modules.get(name)!, modules })
    if (proof.proved) writeFileSync(directory + name + ".json", JSON.stringify({ key, proof }))
    return { ...proof, known: false }
  }))
  closePool()
  return results
}
