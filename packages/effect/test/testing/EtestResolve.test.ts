import { assert, it } from "@effect/vitest"
import { execFile } from "node:child_process"
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import * as Module from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

it.skipIf(
  Module.registerHooks === undefined || process.versions.bun !== undefined || process.versions.deno !== undefined
)(
  "workspace hooks and Deno maps agree on JSONC paths, exact matches and longest prefixes",
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "etest-resolve-"))
    try {
      const base = join(cwd, "packages/effect")
      for (const path of ["scripts/etest-resolve.ts", "src/internal/jsonParser.ts"]) {
        const target = join(base, path)
        await mkdir(dirname(target), { recursive: true })
        await copyFile(new URL("../../" + path, import.meta.url), target)
      }
      for (const [file, value] of [["target", 42], ["specific/test", 1], ["specific/exact", 2], ["test", 3]] as const) {
        const path = join(cwd, file + ".mjs")
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, `export default ${value}`)
      }
      await writeFile(
        join(cwd, "tsconfig.tests.json"),
        String.raw`{
        // A comma before a brace inside a string is literal.
        "compilerOptions": { "paths": {
          "alias,}": ["target.mjs"], "dir": ["ends\\"],
          "pkg/*": ["./*.mjs"],
          "pkg/specific/*": ["./missing/*.mjs", "./*.mjs"],
          "pkg/specific/exact": ["target.mjs"],
        }, },
      }`
      )
      const { stdout } = await promisify(execFile)(process.execPath, [
        "--input-type=module",
        "-e",
        `
          import { readFileSync, rmSync } from "node:fs"
          const { writeImportMap } = await import("./packages/effect/scripts/etest-resolve.ts")
          const file = writeImportMap()
          const { imports } = JSON.parse(readFileSync(file, "utf8"))
          rmSync(file)
          for (const specifier of ["alias,}", "pkg/specific/test", "pkg/specific/exact"]) {
            console.log((await import(specifier)).default, imports[specifier])
          }
        `
      ], { cwd, timeout: 5_000, killSignal: "SIGKILL" })
      const target = pathToFileURL(join(cwd, "target.mjs")).href
      assert.deepStrictEqual(stdout.trim().split(/\r?\n/), [
        `42 ${target}`,
        `3 ${pathToFileURL(join(cwd, "test.mjs")).href}`,
        `42 ${target}`
      ])
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  },
  10_000
)
