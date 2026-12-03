// Quick gzip sizes of the bundle-size apps and the rows entry, bundled with esbuild from
// packages/effect/src (not the packed package that bundle-size-ui measures).
// Usage: node sizes.mjs [repo root, default .]
import { createRequire } from "node:module"
import * as fs from "node:fs"
import * as path from "node:path"
import { gzipSync } from "node:zlib"
const root = path.resolve(process.argv[2] ?? ".")
const require = createRequire(path.resolve("packages/effect/package.json"))
const { build } = require("esbuild")
const entries = {
  counter: "packages/effect/benchmark/ui/bundle-size/counter.ts",
  features: "packages/effect/benchmark/ui/bundle-size/features.ts",
  menu: "packages/effect/benchmark/ui/bundle-size/menu.ts",
  rows: "packages/effect/benchmark/ui/rows/entry.ts"
}
const out = {}
for (const [name, entry] of Object.entries(entries)) {
  const code = (await build({
    entryPoints: [path.join(root, entry)], bundle: true, minify: true, format: name === "rows" ? "iife" : "esm",
    platform: "browser", target: "es2023", define: { "process.env.NODE_ENV": "\"production\"" },
    conditions: ["production"], write: false, logLevel: "error",
    nodePaths: [path.resolve("packages/effect/node_modules"), path.resolve("node_modules")],
    plugins: [{ name: "effect", setup(b) {
      b.onResolve({ filter: /^effect(\/.*)?$/ }, (args) => {
        const base = path.join(root, "packages/effect/src", args.path.slice("effect".length))
        return { path: fs.existsSync(base + "/index.ts") ? base + "/index.ts" : base + ".ts" }
      })
    } }]
  })).outputFiles[0].contents
  out[name] = { raw: code.length, gzip: gzipSync(code).length }
}
console.log(JSON.stringify(out))
