// A/B of two source trees on rows ops, with more steps than bench-ui so small changes show. Each round
// runs both bundles, alternating which goes first, on fresh pages: the median of `steps` measured steps.
// Prints per op the median across rounds and the median of the per-round B/A ratios.
// Usage: node ab.mjs <rootA> <rootB> [ops=create1k,replace1k,append1k] [rounds=8] [steps=21] [variant=lazy]
// A root holds packages/effect/benchmark/ui/rows/entry.ts and packages/effect/src. Run from the effect repo root.
import { execSync } from "node:child_process"
import { createRequire } from "node:module"
import * as fs from "node:fs"
import * as path from "node:path"
const require = createRequire(path.resolve("packages/effect/package.json"))
const { build } = require("esbuild")
const { chromium } = require("playwright")
const [a, b] = process.argv.slice(2, 4).map((r) => path.resolve(r))
const ops = (process.argv[4] ?? "create1k,replace1k,append1k").split(",")
const rounds = Number(process.argv[5] ?? 8)
const steps = Number(process.argv[6] ?? 21)
const variant = process.argv[7] ?? "lazy"
const bundle = async (root) => (await build({
  entryPoints: [path.join(root, "packages/effect/benchmark/ui/rows/entry.ts")], bundle: true, minify: true,
  format: "iife", platform: "browser", target: "es2023", define: { "process.env.NODE_ENV": "\"production\"" },
  conditions: ["production"], write: false, logLevel: "error",
  nodePaths: [path.resolve("packages/effect/node_modules"), path.resolve("node_modules")],
  plugins: [{ name: "effect", setup(b) {
    b.onResolve({ filter: /^effect(\/.*)?$/ }, (args) => {
      const base = path.join(root, "packages/effect/src", args.path.slice("effect".length))
      return { path: fs.existsSync(base + "/index.ts") ? base + "/index.ts" : base + ".ts" }
    })
  } }]
})).outputFiles[0].text
const code = [await bundle(a), await bundle(b)]
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? execSync("which chromium").toString().trim(), headless: true })
const once = async (side, op) => {
  const page = await browser.newPage()
  await page.route("http://localhost/", (route) => route.fulfill({ contentType: "text/html", headers: { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }, body: "<!doctype html><html><body></body></html>" }))
  await page.goto("http://localhost/")
  await page.addScriptTag({ content: code[side] })
  const warm = op === "create10k" ? 1 : 3
  const n = op === "create10k" ? Math.max(3, Math.round(steps / 4)) : steps
  const t = await page.evaluate(([v, o, w, n]) => window.bench(v, o, w, n), [variant, op, warm, n])
  await page.close()
  return t
}
const med = (xs) => { const s = [...xs].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }
for (const op of ops) {
  const ta = [], tb = [], ratio = []
  for (let r = 0; r < rounds; r++) {
    const first = r % 2
    const t = []
    t[first] = await once(first, op)
    t[1 - first] = await once(1 - first, op)
    ta.push(t[0]); tb.push(t[1]); ratio.push(t[1] / t[0])
  }
  const pct = ((med(ratio) - 1) * 100).toFixed(1)
  console.log(op.padEnd(10), "A", med(ta).toFixed(2), "B", med(tb).toFixed(2), "B vs A", (pct > 0 ? "+" : "") + pct + "%", "ratios", ratio.map((x) => x.toFixed(3)).join(" "))
}
await browser.close()
