// Shape overhead: time to build n keyed rows of a kind, per source tree, rotating which tree goes first.
// Usage (from the main effect checkout): node shapes.mjs <root,...> [kinds] [n=1000] [rounds=8] [steps=21]
// Prints per kind the median per-round ratio of each root against the first.
import { execSync } from "node:child_process"
import { createRequire } from "node:module"
import * as fs from "node:fs"
import * as path from "node:path"
const require = createRequire(path.resolve("packages/effect/package.json"))
const { build } = require("esbuild")
const { chromium } = require("playwright")
const roots = process.argv[2].split(",").map((r) => path.resolve(r))
const kinds = (process.argv[3] ?? "unlike,pairs,triples,varying,uniform").split(",")
const n = Number(process.argv[4] ?? 1000)
const rounds = Number(process.argv[5] ?? 8)
const steps = Number(process.argv[6] ?? 21)
const entry = path.join(path.dirname(new URL(import.meta.url).pathname), "shapes-entry.ts")
const nodePaths = [path.resolve("packages/effect/node_modules"), path.resolve("node_modules")]
const bundle = async (root) => (await build({
  entryPoints: [entry], bundle: true, minify: true, format: "iife", platform: "browser", target: "es2023",
  define: { "process.env.NODE_ENV": "\"production\"" }, conditions: ["production"], write: false, logLevel: "error", nodePaths,
  plugins: [{ name: "effect", setup(b) {
    b.onResolve({ filter: /^effect(\/.*)?$/ }, (args) => {
      const sub = args.path.slice("effect".length)
      const base = path.join(root, "packages/effect/src", sub)
      const file = fs.existsSync(base + "/index.ts") ? base + "/index.ts" : base + ".ts"
      return { path: file }
    })
  } }]
})).outputFiles[0].text
const code = await Promise.all(roots.map(bundle))
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? execSync("which chromium").toString().trim(), headless: true })
const once = async (side, kind) => {
  const page = await browser.newPage()
  await page.route("http://localhost/", (route) => route.fulfill({ contentType: "text/html", headers: { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }, body: "<!doctype html><html><body></body></html>" }))
  await page.goto("http://localhost/")
  await page.addScriptTag({ content: code[side] })
  const t = await page.evaluate(([k, n, s]) => window.shapes(k, n, 3, s), [kind, n, steps])
  await page.close()
  return t
}
const med = (xs) => { const s = [...xs].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }
for (const kind of kinds) {
  const times = roots.map(() => [])
  for (let r = 0; r < rounds; r++) {
    for (let k = 0; k < roots.length; k++) {
      const side = (r + k) % roots.length
      times[side].push(await once(side, kind))
    }
  }
  const line = [kind.padEnd(8), roots.map((_, i) => path.basename(roots[i]) + " " + med(times[i]).toFixed(2)).join("  ")]
  for (let i = 1; i < roots.length; i++) {
    const pct = ((med(times[i].map((t, r) => t / times[0][r])) - 1) * 100).toFixed(1)
    line.push(path.basename(roots[i]) + " vs " + path.basename(roots[0]) + " " + (pct > 0 ? "+" : "") + pct + "%")
  }
  console.log(line.join("  "))
}
await browser.close()
