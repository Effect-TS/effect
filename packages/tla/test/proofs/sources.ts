import { readdirSync, readFileSync } from "node:fs"

// TLA-ts resolves package exports in its in-memory filesystem. Mirror the
// workspace package there so drivers use the same imports as ordinary tests.
const root = new URL("../../../effect/", import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), "utf8")
const workspace = new Map([["node_modules/effect/package.json", read("package.json")]])
for (const entry of readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" }).sort()) {
  if (!entry.endsWith(".ts")) continue
  const path = "src/" + entry.replaceAll("\\", "/")
  workspace.set("node_modules/effect/" + path, read(path))
}

// Negative controls only change the checker's in-memory copy.
const mutations = {
  interrupt: ["f.interruptUnsafe(parentFiber!.id, annotations)", "undefined"],
  suspend: ["return thunk()", "return exitVoid"],
  drop: ["this._autoYielded = automatic\n      this.evaluate(effect)", "this._autoYielded = automatic"]
} as const

export type Mutation = keyof typeof mutations

// Both proofs share the module-level snapshot. A shallow copy isolates overrides
// while retaining references to all unchanged source strings.
export const effectSources = (
  assumptions?: Readonly<Record<string, string>>,
  mutation?: Mutation
): ReadonlyMap<string, string> => {
  if (!assumptions && !mutation) return workspace
  const files = new Map(workspace)
  for (const [path, source] of Object.entries(assumptions ?? {})) {
    if (workspace.has(path)) throw new Error("Assumption shadows source " + path)
    files.set(path, source)
  }
  if (mutation) {
    const path = "node_modules/effect/src/internal/effect.ts"
    const source = workspace.get(path)
    const [target, replacement] = mutations[mutation]
    if (!source || source.split(target).length !== 2) throw new Error("Expected one mutation target for " + mutation)
    files.set(path, source.replace(target, replacement))
  }
  return files
}
