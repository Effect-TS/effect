// Resolve workspace aliases from tsconfig.tests.json without adding cyclic
// package dependencies. Node installs hooks in both the driver and worker.
// Bun inherits --tsconfig-override. Deno needs an import map for static imports
// because its hooks only see the outer dynamic import.
import type * as JsonParser from "effect/internal/jsonParser"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import * as Module from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const isBun = process.versions.bun !== undefined
const isDeno = (process.versions as Record<string, string | undefined>).deno !== undefined

// Let nested workers and CLI invocations reuse the compiled TypeScript.
if (!isBun && !isDeno && process.env.NODE_DISABLE_COMPILE_CACHE === undefined) {
  process.env.NODE_COMPILE_CACHE ??= join(tmpdir(), "node-compile-cache")
  Module.enableCompileCache(process.env.NODE_COMPILE_CACHE)
}

/** The root of the repository, with a trailing slash */
export const root = fileURLToPath(new URL("../../..", import.meta.url))

// Use the dependency-free parser before installing the workspace resolver.
const { parse }: typeof JsonParser = await import(new URL("../src/internal/jsonParser.ts", import.meta.url).href)
const config = parse(readFileSync(join(root, "tsconfig.tests.json"), "utf8").replace(/^\uFEFF/, ""), "JSONC", true)
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
if (!isRecord(config) || !isRecord(config.compilerOptions) || !isRecord(config.compilerOptions.paths)) {
  throw new Error("Missing compilerOptions.paths in tsconfig.tests.json")
}
// Share TypeScript's precedence between the Node hook and Deno import map.
const exact = new Map<string, ReadonlyArray<string>>()
const patterns: Array<{ prefix: string; suffix: string; targets: ReadonlyArray<string> }> = []
for (const [key, targets] of Object.entries(config.compilerOptions.paths)) {
  if (!Array.isArray(targets) || !targets.every((path) => typeof path === "string")) {
    throw new Error(`Invalid path mapping for ${key} in tsconfig.tests.json`)
  }
  const star = key.indexOf("*")
  if (star < 0) exact.set(key, targets)
  else patterns.push({ prefix: key.slice(0, star), suffix: key.slice(star + 1), targets })
}
patterns.sort((a, b) => b.prefix.length - a.prefix.length)

const pathTargets = (specifier: string): ReadonlyArray<string> => {
  const targets = exact.get(specifier)
  if (targets !== undefined) return targets
  for (const { prefix, suffix, targets } of patterns) {
    if (
      specifier.length < prefix.length + suffix.length || !specifier.startsWith(prefix) || !specifier.endsWith(suffix)
    ) continue
    const matched = specifier.slice(prefix.length, specifier.length - suffix.length)
    return targets.map((target) => target.replace("*", () => matched))
  }
  return []
}

// A TypeScript file of the repository's packages, outside `node_modules`: an
// ES module (every package is `"type": "module"`) at its real path
const rootUrl = pathToFileURL(root).href
const isSourceUrl = (url: string): boolean =>
  url.startsWith(rootUrl) && url.endsWith(".ts") && !url.includes("/node_modules/")
// What Node's resolver would find for a source file that exists, without it:
// most imports are relative imports between source files, and its lookups of
// the package scope for each cost a fifth of a worker's start
const resolved = (url: string) => ({ url, format: "module-typescript", shortCircuit: true }) as const

if (!isBun) {
  Module.registerHooks({
    resolve: (specifier, context, nextResolve) => {
      const parent = context.parentURL
      if (
        !isDeno && parent !== undefined && (specifier.startsWith("./") || specifier.startsWith("../")) &&
        isSourceUrl(parent)
      ) {
        const url = new URL(specifier, parent)
        if (isSourceUrl(url.href) && existsSync(url)) return resolved(url.href)
      }
      for (const target of pathTargets(specifier)) {
        const file = join(root, target)
        if (existsSync(file)) {
          const url = pathToFileURL(file).href
          return !isDeno && isSourceUrl(url) ? resolved(url) : nextResolve(url, context)
        }
      }
      return nextResolve(specifier, context)
    }
  })
}

/**
 * Writes the `paths` of `tsconfig.tests.json` as an import map for Deno, and
 * returns its path.
 *
 * An import map cannot add the `.ts` of a pattern such as `effect/*` →
 * `./packages/effect/src/*.ts`, so it lists every file a pattern matches, as
 * its own entry. As with `paths`, an exact pattern wins over a pattern with
 * `*`, a longer prefix over a shorter one, and the first target that exists.
 */
export const writeImportMap = (): string => {
  const imports: Record<string, string> = {}
  const add = (specifier: string, file: string) => {
    imports[specifier] ??= pathToFileURL(file).href
  }
  for (const [specifier, targets] of exact) {
    for (const target of targets) {
      const file = join(root, target)
      if (existsSync(file)) add(specifier, file)
    }
  }
  for (const { prefix, suffix, targets } of patterns) {
    for (const target of targets) {
      const [dir, extension] = target.split("*")
      if (!existsSync(join(root, dir))) continue
      for (const entry of readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })) {
        if (!entry.endsWith(extension)) continue
        const matched = entry.slice(0, entry.length - extension.length).replaceAll("\\", "/")
        add(prefix + matched + suffix, join(root, dir, entry))
      }
    }
  }
  // one per checkout of the repository, whose files it names
  const directory = join(tmpdir(), "etest")
  mkdirSync(directory, { recursive: true })
  const file = join(directory, `import-map-${createHash("sha256").update(root).digest("hex").slice(0, 16)}.json`)
  // another run may read it meanwhile
  const partial = `${file}.${process.pid}`
  writeFileSync(partial, JSON.stringify({ imports }))
  renameSync(partial, file)
  return file
}
