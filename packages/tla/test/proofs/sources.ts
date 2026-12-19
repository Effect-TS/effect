import { readdirSync, readFileSync } from "node:fs"

// TLA-ts resolves package exports in its in-memory filesystem. Mirror the
// workspace package there so drivers use the same imports as ordinary tests.
const root = new URL("../../../effect/", import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), "utf8")
const files: Record<string, string> = { "node_modules/effect/package.json": read("package.json") }
for (const entry of readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" }).sort()) {
  if (!entry.endsWith(".ts")) continue
  const path = "src/" + entry.replaceAll("\\", "/")
  files["node_modules/effect/" + path] = read(path)
}

// Negative controls only change the checker's in-memory copy.
const mutations = {
  interrupt: ["f.interruptUnsafe(parentFiber!.id, annotations)", "undefined"],
  suspend: ["return thunk()", "return exitVoid"],
  drop: ["this._autoYielded = automatic\n      this.evaluate(effect)", "this._autoYielded = automatic"]
} as const

export const effectSources = (mutation?: keyof typeof mutations) => {
  if (!mutation) return files
  const path = "node_modules/effect/src/internal/effect.ts"
  const source = files[path]
  const [target, replacement] = mutations[mutation]
  if (source.split(target).length !== 2) throw new Error("Expected one mutation target for " + mutation)
  return { ...files, [path]: source.replace(target, replacement) }
}
