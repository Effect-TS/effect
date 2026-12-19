import { readdirSync, readFileSync } from "node:fs"
import { select } from "../harness.ts"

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

type Mutation = "interrupt" | "suspend" | "drop"
export const effectSources = (mutation?: Mutation) => {
  if (!mutation) return files
  const path = "node_modules/effect/src/internal/effect.ts"
  const source = files[path]
  if (mutation === "drop") {
    const target = "this._autoYielded = automatic\n      this.evaluate(effect)"
    if (source.split(target).length !== 2) throw new Error("Continuation target moved")
    return { ...files, [path]: source.replace(target, "this._autoYielded = automatic") }
  }
  const original = select(source, [mutation === "interrupt" ? "iterateConcurrentImpl" : "suspend"])
  const changed = mutation === "interrupt"
    ? original.replace("f.interruptUnsafe(parentFiber!.id, annotations)", "undefined")
    : original.replace("return thunk()", "return exitVoid")
  if (changed === original) throw new Error("Mutation target moved")
  return { ...files, [path]: source.replace(original, () => changed) }
}
