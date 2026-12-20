import { readdirSync, readFileSync } from "node:fs"

const root = new URL("../../../effect/", import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), "utf8")
export const files = new Map([["node_modules/effect/package.json", read("package.json")]])
for (const entry of readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" }).sort()) {
  if (!entry.endsWith(".ts")) continue
  const path = "src/" + entry.replaceAll("\\", "/")
  files.set("node_modules/effect/" + path, read(path))
}

// Only the coordinator proof substitutes the child fork boundary.
export const allFiles = () => {
  const inputs = new Map(files)
  inputs.set("fiber.ts", readFileSync(new URL("fiber.ts", import.meta.url), "utf8"))
  const path = "node_modules/effect/src/internal/effect.ts"
  const source = inputs.get(path)!
  const declaration = /^export const forkUnsafe = <[^\n]+\n[\s\S]*?^\}$/gm
  if (source.match(declaration)?.length !== 1) throw new Error("Expected one forkUnsafe definition")
  inputs.set(
    path,
    source.replace(declaration, "export { forkUnsafe }\nimport { fork as forkUnsafe } from \"../../../../fiber.ts\"")
  )
  return inputs
}
