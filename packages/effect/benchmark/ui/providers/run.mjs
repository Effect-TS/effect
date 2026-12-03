// Hosted providers against owners rendered in the view, for effect/ui, in headless Chromium.
//
// Run from the repository root:
//
//   node packages/effect/benchmark/ui/providers/run.mjs [--rows 1000] [--read-every 1] [--rounds 7]
//     [--repeats 31] [--warmup 1000] [--cycles 21] [--order tick,touch,open,tenant]
//     [--variants tree-boundary,hosted-boundary] [--series tick] [--profile hosted-flat:tick]
//     [--chromium <path>]
//
// The browser is --chromium, else $CHROMIUM, else `chromium` on PATH, else the Chromium that the
// `playwright` dev dependency installed. entry.ts is bundled with esbuild (minified IIFE, es2023,
// production) straight from packages/effect/src, so it measures the working tree. `--profile` writes a
// .cpuprofile to scratchpad/ and prints its self times; delete the file when done.
//
// Every variant mounts the same root: a tick counter, a Poker that sends to the Provider, and
// `--rows` keyed row components, of which every `--read-every`th reads the Provider's shared value.
// The Provider is one `Component.define` owner whose shared value is its `open` id and its `tenant` prop.
//
//   tree-*          the Provider is rendered in the root's view, around everything else.
//   hosted-*        the root's view has no Provider: `Component.withProviders(Root, [Provider])`.
//   *-props-*       the Provider's `tenant` prop comes from the root's Model: `props: { tenant }` in the
//                   view, or the entry `[Provider, (props, model) => ({ tenant: model.tenant })]`.
//   *-boundary      root -> List -> rows. List is a normal component, so it skips on equal props.
//   *-flat          root -> rows. The rows are written straight into the root's view.
//
// Metrics, in milliseconds from just before the message (or the mount) to the first microtask after
// the render flush. Not layout or paint:
//
//   mount     BrowserHost.mountEffect into an empty container until every row is in the DOM.
//   hydrate   HtmlHydrate.hydrateEffect over HtmlServer.renderToHtml output until `adopted`.
//   open      a Provider message that changes what it shares. Every reader renders.
//   touch     a Provider message that changes its Model but not what it shares.
//   tick      a root message that has nothing to do with the Provider.
//   tenant    props variants: a root message that changes the Provider's `tenant` prop. Every reader
//             renders and writes one attribute.
//   unmount   closing the mount's scope.
//
// The view calls per operation are counted in the page and printed under the times: the root (app),
// the closure the in-view Provider is given (closure), List (list), reader rows (reader), plain rows
// (plain) and calls of the props function (p).
//
// Protocol. A round opens a fresh page per variant. On it the root is mounted and unmounted `--cycles`
// times, each update metric in `--order` runs `--warmup` unmeasured and `--repeats` measured times on
// the last mount, and one server render is hydrated `--cycles` times. A round's figure is the median
// of those. Variant order rotates each round. The table shows the median across rounds and the range
// (min-max), then the hosted / in-view ratio taken per round. An update that shows later than the
// first microtask fails the run, as does a reader count that isn't what the operation should render.
//
// Order. `tick` runs first because the variants would otherwise reach it unevenly warm. An in-view
// Provider's `touch` runs its closure, which patches every row as `tick` does. A hosted Provider's
// doesn't, so after `--order open,touch,tick,tenant` its ticks run colder code for a thousand or two
// repeats and read as a slowdown. `--warmup 0 --repeats 6000 --series tick` prints one metric in the
// order it ran, in 30 buckets, and shows it under either order.
//
// Treat results as exploratory: compare variants within one run on one machine.
import { build } from "esbuild"
import { execSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { parseArgs } from "node:util"
import { chromium } from "playwright"

const { values } = parseArgs({
  options: {
    rows: { type: "string", default: "1000" },
    "read-every": { type: "string", default: "1" },
    rounds: { type: "string", default: "7" },
    repeats: { type: "string", default: "31" },
    warmup: { type: "string", default: "1000" },
    cycles: { type: "string", default: "21" },
    order: { type: "string", default: "tick,touch,open,tenant" },
    variants: { type: "string" },
    profile: { type: "string" },
    series: { type: "string" },
    chromium: { type: "string" }
  }
})
const count = Number(values.rows)
const readEvery = Number(values["read-every"])
const rounds = Number(values.rounds)
const repeats = Number(values.repeats)
const warmup = Number(values.warmup)
const cycles = Number(values.cycles)
const order = values.order.split(",")

const dir = import.meta.dirname
const out = path.join(process.cwd(), "scratchpad/providers.bundle.js")
await build({
  entryPoints: [path.join(dir, "entry.ts")],
  bundle: true,
  minify: values.profile === undefined,
  format: "iife",
  platform: "browser",
  target: "es2023",
  define: { "process.env.NODE_ENV": "\"production\"" },
  outfile: out,
  logLevel: "error"
})

const which = () => {
  try {
    return execSync("which chromium", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || undefined
  } catch {
    return undefined
  }
}
const executablePath = values.chromium ?? process.env.CHROMIUM ?? which()
const browser = await chromium.launch({ executablePath, headless: true })
console.log("chromium " + browser.version() + " (" + (executablePath ?? "playwright") + "), node " + process.version)

// Cross-origin isolation gives the page its finest performance.now() resolution, as in ../../hostperf.
const origin = "http://localhost"
const headers = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }
const script = fs.readFileSync(out, "utf8")
fs.rmSync(out)
const open = async () => {
  const context = await browser.newContext()
  await context.route(origin + "/**", (route) =>
    new URL(route.request().url()).pathname === "/providers.js"
      ? route.fulfill({ headers, contentType: "text/javascript", body: script })
      : route.fulfill({
        headers,
        contentType: "text/html",
        body: "<!doctype html><html><body><script src=\"/providers.js\"></script></body></html>"
      }))
  const page = await context.newPage()
  page.on("pageerror", (error) => console.error("page error:", error.message))
  await page.goto(origin + "/")
  await page.waitForFunction(() => window.bench !== undefined)
  return page
}

if (values.profile !== undefined) {
  // Profiles many repeats of one operation of one variant, and prints the functions with the most self time.
  const [name, op] = values.profile.split(":")
  const page = await open()
  const session = await page.context().newCDPSession(page)
  await session.send("Profiler.enable")
  await session.send("Profiler.setSamplingInterval", { interval: 50 })
  await page.evaluate(([n, c, e]) => window.prepare(n, c, e), [name, count, readEvery])
  await page.evaluate(([o]) => window.step(o, 200), [op])
  await session.send("Profiler.start")
  await page.evaluate(([o]) => window.step(o, 2000), [op])
  const { profile } = await session.send("Profiler.stop")
  const self = new Map()
  const total = profile.timeDeltas.reduce((a, b) => a + b, 0)
  const byId = new Map(profile.nodes.map((node) => [node.id, node]))
  profile.samples.forEach((id, index) => {
    const frame = byId.get(id).callFrame
    const key = (frame.functionName || "(anonymous)") + ":" + frame.lineNumber
    self.set(key, (self.get(key) ?? 0) + profile.timeDeltas[index])
  })
  console.log(name + " " + op + ", self time over 2000 steps, " + (total / 1000).toFixed(0) + " ms sampled")
  for (const [key, time] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) {
    console.log((time / 1000).toFixed(1).padStart(8) + " ms " + (100 * time / total).toFixed(1).padStart(5) + "%  " + key)
  }
  fs.writeFileSync(path.join(process.cwd(), "scratchpad/providers-" + name + "-" + op + ".cpuprofile"), JSON.stringify(profile))
  await browser.close()
  process.exit(0)
}

const probe = await open()
const all = await probe.evaluate(() => window.variants)
await probe.context().close()
const names = values.variants ? values.variants.split(",") : all
const results = Object.fromEntries(names.map((name) => [name, []]))
for (let round = 0; round < rounds; round++) {
  for (let i = 0; i < names.length; i++) {
    const name = names[(i + round) % names.length]
    const page = await open()
    results[name].push(await page.evaluate((args) => window.bench(...args), [name, count, readEvery, repeats, warmup, cycles, order]))
    await page.context().close()
  }
}
await browser.close()

const stat = (list, digits = 3) => {
  const sorted = [...list].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)].toFixed(digits) + " (" + sorted[0].toFixed(digits) + "-" +
    sorted[sorted.length - 1].toFixed(digits) + ")"
}
const metrics = ["mount", "hydrate", "open", "touch", "tick", "tenant", "unmount"]
console.log(
  count + " rows, " + results[names[0]][0].readers + " readers, " + rounds + " rounds, " + repeats +
    " repeats after " + warmup + ", " + cycles + " cycles, order " + order.join(",") + ", timer resolution " + results[names[0]][0].resolution.toFixed(4) + " ms, median (min-max) ms"
)
for (const name of names) {
  const rows = results[name]
  console.log(
    name.padEnd(22),
    metrics.filter((key) => rows[0][key] != null).map((key) => key + " " + stat(rows.map((r) => r[key]))).join(" | ")
  )
}
// Each round measured both, so the ratio is taken per round: above 1, hosted took longer.
console.log("\nhosted / tree, per round, median (min-max)")
for (const name of names.filter((n) => n.startsWith("hosted-"))) {
  const tree = results[name.replace("hosted-", "tree-")]
  if (tree === undefined) continue
  const rows = results[name]
  console.log(
    name.padEnd(22),
    metrics.filter((key) => rows[0][key] != null).map((key) =>
      key + " " + stat(rows.map((r, i) => r[key] / tree[i][key]), 2)
    ).join(" | ")
  )
}
if (values.series !== undefined) {
  // One metric in the order it ran, to show warmup: the measured repeats in 30 buckets, each the median of its
  // repeats, then the median of that bucket across rounds.
  const size = Math.ceil(repeats / 30)
  const mid = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]
  console.log("\n" + values.series + " in order, buckets of " + size + " repeats, median across rounds, ms")
  for (const name of names) {
    const rows = results[name].map((r) => r.samples[values.series]).filter((s) => s != null)
    if (rows.length === 0) continue
    const buckets = []
    for (let from = 0; from < repeats; from += size) {
      buckets.push(mid(rows.map((s) => mid(s.slice(from, from + size)))).toFixed(3))
    }
    console.log(name.padEnd(22), buckets.join(" "))
  }
}
console.log("\nview calls per operation (app/closure/list/reader/plain, props-function calls)")
for (const name of names) {
  const counts = results[name][0].counts
  console.log(
    name.padEnd(22),
    Object.entries(counts).filter(([, c]) => c != null).map(([op, c]) =>
      op + " " + [c.app, c.closure, c.list, c.reader, c.plain].join("/") + (c.props > 0 ? " p" + c.props : "")
    ).join(" | ")
  )
}
