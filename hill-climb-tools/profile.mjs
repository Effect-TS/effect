// Profiles one effect/ui rows op over many steps and prints self and inclusive time.
// Usage: node profile.mjs <variant:op> [steps] [top]   (run from the effect repo root)
import { createRequire } from "node:module"
import * as path from "node:path"
// esbuild and playwright are dev dependencies of packages/effect.
const require = createRequire(path.resolve("packages/effect/package.json"))
const { build } = require("esbuild")
const { chromium } = require("playwright")

const [variant, op] = process.argv[2].split(":")
const steps = Number(process.argv[3] ?? 40)
const top = Number(process.argv[4] ?? 40)
const entry = path.resolve("packages/effect/benchmark/ui/rows/entry.ts")
const code = (await build({
  entryPoints: [entry], bundle: true, minify: false, format: "iife", platform: "browser",
  target: "es2023", define: { "process.env.NODE_ENV": "\"production\"" }, conditions: ["production"],
  write: false, logLevel: "error"
})).outputFiles[0].text
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? require("node:child_process").execSync("which chromium").toString().trim(), headless: true, args: ["--js-flags=--expose-gc"] })
const page = await browser.newPage()
await page.route("http://localhost/", (route) => route.fulfill({ contentType: "text/html", headers: { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }, body: "<!doctype html><html><body></body></html>" }))
await page.goto("http://localhost/")
await page.addScriptTag({ content: code })
await page.evaluate(([v, o]) => window.bench(v, o, 3, 3), [variant, op])
const cdp = await page.context().newCDPSession(page)
await cdp.send("Profiler.enable")
await cdp.send("Profiler.setSamplingInterval", { interval: 25 })
const profiles = []
cdp.on("Profiler.consoleProfileFinished", ({ profile }) => profiles.push(profile))
const median = await page.evaluate(([v, o, n]) => window.bench(v, o, 0, n, true), [variant, op, steps])
await browser.close()
const self = new Map(), incl = new Map()
let total = 0
const key = (n) => (n.callFrame.functionName || "(anon)") + ":" + n.callFrame.lineNumber
for (const p of profiles) {
  const byId = new Map(p.nodes.map((n) => [n.id, n]))
  const parent = new Map()
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  for (let i = 1; i < p.samples.length; i++) {
    const dt = p.timeDeltas[i] ?? 0
    let id = p.samples[i]
    const n = byId.get(id)
    const fn = n.callFrame.functionName
    if (fn === "(idle)" || fn === "(program)" || fn === "(root)") continue
    total += dt
    self.set(key(n), (self.get(key(n)) ?? 0) + dt)
    const seen = new Set()
    while (id !== undefined) {
      const k = key(byId.get(id))
      if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + dt) }
      id = parent.get(id)
    }
  }
}
const per = (v) => (v / 1000 / profiles.length).toFixed(4).padStart(8)
console.log(variant + ":" + op + " median " + median.toFixed(3) + " ms (profiled); busy per step " + per(total) + " ms over " + profiles.length + " steps")
const pr = (m, label) => { console.log("-- " + label + " (ms per step)"); for (const [k, v] of [...m].sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(per(v), k) }
pr(self, "self"); pr(incl, "inclusive")
