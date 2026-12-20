import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"

const root = new URL("../../../effect/", import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), "utf8")
export const files = new Map([["node_modules/effect/package.json", read("package.json")]])
for (const entry of readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" }).sort()) {
  if (!entry.endsWith(".ts")) continue
  const path = "src/" + entry.replaceAll("\\", "/")
  files.set("node_modules/effect/" + path, read(path))
}

// Both coordinator suites can inspect a local commit without changing
// the checkout. No fetching or substitution in the runtime proofs.
export const coordinatorSource = () => {
  const revision = process.env.TLA_COORDINATOR_REVISION
  if (!revision) return files.get("node_modules/effect/src/internal/effect.ts")!
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("Expected a full local commit hash")
  return execFileSync("git", ["show", revision + ":packages/effect/src/internal/effect.ts"], {
    cwd: root,
    encoding: "utf8"
  })
}

// Only the coordinator proof substitutes the child fork boundary.
export const allFiles = () => {
  const inputs = new Map(files)
  inputs.set("fiber.ts", readFileSync(new URL("fiber.ts", import.meta.url), "utf8"))
  const path = "node_modules/effect/src/internal/effect.ts"
  const source = coordinatorSource()
  const declaration = /^export const forkUnsafe = <[^\n]+\n[\s\S]*?^\}$/gm
  if (source.match(declaration)?.length !== 1) throw new Error("Expected one forkUnsafe definition")
  inputs.set(
    path,
    source.replace(declaration, "export { forkUnsafe }\nimport { fork as forkUnsafe } from \"../../../../fiber.ts\"")
  )
  return inputs
}
