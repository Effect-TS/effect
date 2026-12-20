import { readdirSync, readFileSync } from "node:fs"

const root = new URL("../../../effect/", import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), "utf8")
export const files = new Map([["node_modules/effect/package.json", read("package.json")]])
for (const entry of readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" }).sort()) {
  if (!entry.endsWith(".ts")) continue
  const path = "src/" + entry.replaceAll("\\", "/")
  files.set("node_modules/effect/" + path, read(path))
}
