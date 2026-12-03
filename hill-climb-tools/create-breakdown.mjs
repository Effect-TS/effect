// Splits the CPU time of one rows op into native DOM work, view construction, kernel, DOM host and the
// rest, by the bundle module each sampled function is in. Usage: node create-breakdown.mjs <variant:op> [steps] [root]
// root holds packages/effect/benchmark/ui/rows/entry.ts and packages/effect/src (default .). Run from the
// effect repo root.
import { execSync } from "node:child_process"
import { createRequire } from "node:module"
import * as path from "node:path"
const require = createRequire(path.resolve("packages/effect/package.json"))
const { build } = require("esbuild")
const { chromium } = require("playwright")
const [variant, op] = process.argv[2].split(":")
const steps = Number(process.argv[3] ?? 40)
const root = path.resolve(process.argv[4] ?? ".")
const code = (await build({
  entryPoints: [path.join(root, "packages/effect/benchmark/ui/rows/entry.ts")], bundle: true, minify: false,
  format: "iife", platform: "browser", target: "es2023", define: { "process.env.NODE_ENV": "\"production\"" },
  conditions: ["production"], write: false, logLevel: "error"
})).outputFiles[0].text
// esbuild starts each module of an unminified bundle with a "// <path>" line.
const starts = []
code.split("\n").forEach((line, index) => {
  const m = /^\s*\/\/ (\S+\.(?:ts|mjs|js))$/.exec(line)
  if (m) starts.push([index, m[1]])
})
const moduleAt = (line) => {
  let found = "(bundle)"
  for (const [start, file] of starts) if (start <= line) found = file; else break
  return found
}
const category = (fn, line) => {
  if (fn === "(garbage collector)") return "gc"
  if (line < 0) return "native"
  const file = moduleAt(line)
  if (file.includes("benchmark/ui/rows")) return "benchmark (update, buildRows)"
  if (file.endsWith("ui/internal/kernel.ts")) return "kernel"
  if (file.endsWith("ui/html/internal/dom.ts")) return "host (dom.ts)"
  if (/ui\/html\/internal\/(url|elements)\.ts$|ui\/internal\/attributeName\.ts$/.test(file)) return "host (attribute checks)"
  if (/ui\/(View|Html)\.ts$|ui\/html\/(Html|vocabulary)|ui\/internal\/(builder|html)/.test(file)) return "view construction"
  return "other: " + file.replace(/^.*packages\/effect\/src\//, "")
}
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? execSync("which chromium").toString().trim(), headless: true })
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
const byCat = new Map(), natives = new Map()
let total = 0
for (const p of profiles) {
  const byId = new Map(p.nodes.map((n) => [n.id, n]))
  for (let i = 1; i < p.samples.length; i++) {
    const n = byId.get(p.samples[i])
    const fn = n.callFrame.functionName
    if (fn === "(idle)" || fn === "(program)" || fn === "(root)") continue
    const dt = p.timeDeltas[i] ?? 0
    total += dt
    const c = category(fn, n.callFrame.lineNumber)
    byCat.set(c, (byCat.get(c) ?? 0) + dt)
    if (c === "native") natives.set(fn || "(anon)", (natives.get(fn || "(anon)") ?? 0) + dt)
  }
}
const per = (v) => (v / 1000 / profiles.length).toFixed(3).padStart(7)
console.log(variant + ":" + op + " median " + median.toFixed(3) + " ms (profiled); busy per step " + per(total) + " ms over " + profiles.length + " steps")
for (const [k, v] of [...byCat].sort((a, b) => b[1] - a[1])) console.log(per(v), k)
console.log("-- native, by function")
for (const [k, v] of [...natives].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(per(v), k)
