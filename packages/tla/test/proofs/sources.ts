import { readdirSync, readFileSync } from "node:fs"

const root = new URL("../../../effect/", import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), "utf8")
export const files = new Map([["node_modules/effect/package.json", read("package.json")]])
for (const entry of readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" }).sort()) {
  if (!entry.endsWith(".ts")) continue
  const path = "src/" + entry.replaceAll("\\", "/")
  files.set("node_modules/effect/" + path, read(path))
}

files.set("fiber.ts", readFileSync(new URL("fiber.ts", import.meta.url), "utf8"))
const path = "node_modules/effect/src/internal/effect.ts"
const source = files.get(path)!
const declaration = /^export const forkUnsafe = <[^\n]+\n[\s\S]*?^\}$/gm
if (source.match(declaration)?.length !== 1) throw new Error("Expected one forkUnsafe definition")
files.set(
  path,
  source.replace(declaration, "export { forkUnsafe }\nimport { fork as forkUnsafe } from \"../../../../fiber.ts\"")
)
