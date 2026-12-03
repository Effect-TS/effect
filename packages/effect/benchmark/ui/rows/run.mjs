import { build } from "esbuild"
import { execFileSync, execSync } from "node:child_process"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"
import { parseArgs } from "node:util"
import { gzipSync } from "node:zlib"
import { chromium } from "playwright"

const { values: args } = parseArgs({
  options: {
    rounds: { type: "string", default: "5" },
    ops: { type: "string" },
    variants: { type: "string", default: "plain,component" },
    "memory-only": { type: "boolean", default: false },
    "time-only": { type: "boolean", default: false },
    "ssr-only": { type: "boolean", default: false },
    profile: { type: "string" },
    base: { type: "string" },
    chromium: { type: "string" }
  }
})

if (args.base !== undefined && args.profile !== undefined) {
  throw new Error("--base and --profile can't be combined")
}
const isReact = (variant) => variant.startsWith("react-")
// With --base, each effect/ui variant also runs as "<variant>@<ref>": this benchmark against <ref>'s
// effect.
const variants = (args.profile?.split(":")[0] ?? args.variants).split(",")
  .flatMap((v) =>
    args.base === undefined || isReact(v) ? [v] : [v, v + "@" + args.base]
  )
const nameOf = (variant) => variant.split("@")[0]
// React is a dev dependency of effect, for this baseline only.
const reactModules = path.join(process.cwd(), "packages/effect/node_modules")
const bundles = {
  effect: { name: "rows", entry: path.join(import.meta.dirname, "entry.ts") },
  base: { name: "rows@" + args.base },
  react: { name: "rows-react", entry: path.join(import.meta.dirname, "react.mjs") }
}
const bundleOf = (variant) =>
  isReact(variant)
    ? bundles.react
    : variant.includes("@")
    ? bundles.base
    : bundles.effect
if (args.base !== undefined) {
  // <ref>'s package source with this checkout's entry.ts and harness.ts, so both sides run the same
  // workload; esbuild fails if the entry uses an export <ref> lacks. effect has no runtime
  // dependencies, so it bundles without an install. A directory per run, so that concurrent runs
  // don't share one.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "effect-rows-base-"))
  process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }))
  execFileSync("tar", ["-x", "-C", dir], {
    input: execFileSync("git", [
      "archive",
      args.base,
      "tsconfig.base.json",
      "packages/effect/package.json",
      "packages/effect/tsconfig.json",
      "packages/effect/src"
    ], { maxBuffer: 1 << 30 })
  })
  const rows = path.join(dir, "packages/effect/benchmark/ui/rows")
  fs.mkdirSync(rows, { recursive: true })
  for (const file of ["entry.ts", "harness.ts"]) {
    fs.copyFileSync(path.join(import.meta.dirname, file), path.join(rows, file))
  }
  bundles.base.entry = path.join(rows, "entry.ts")
  console.log(
    "base " + args.base + " = " +
      execFileSync("git", ["rev-parse", "--short", args.base]).toString().trim()
  )
}
// Bundles stay in memory, so a page never loads one that another run rewrote.
for (const bundle of new Set(variants.map(bundleOf))) {
  const result = await build({
    entryPoints: [bundle.entry],
    bundle: true,
    minify: args.profile === undefined,
    format: "iife",
    platform: "browser",
    target: "es2023",
    define: { "process.env.NODE_ENV": "\"production\"" },
    conditions: ["production"],
    nodePaths: bundle === bundles.react ? [reactModules] : [],
    write: false,
    logLevel: "error"
  })
  bundle.code = result.outputFiles[0].text
}
if (args.profile === undefined) {
  // Every variant, the harness and server rendering, so compare a bundle only with the same bundle.
  for (const bundle of new Set(variants.map(bundleOf))) {
    const code = Buffer.from(bundle.code)
    console.log(
      bundle.name + " bundle: " + (code.length / 1000).toFixed(1) +
        " kB, gzip " + (gzipSync(code).length / 1000).toFixed(1) + " kB"
    )
  }
}

const which = () => {
  try {
    return execSync("which chromium", { stdio: ["ignore", "pipe", "ignore"] })
      .toString().trim() || undefined
  } catch {
    return undefined
  }
}
const executablePath = args.chromium ?? process.env.CHROMIUM ?? which()
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--js-flags=--expose-gc"]
})
console.log(
  "chromium " + browser.version() + " (" + (executablePath ?? "playwright") +
    "), node " + process.version
)
if (variants.some(isReact)) {
  const version = (name) =>
    JSON.parse(
      fs.readFileSync(path.join(reactModules, name, "package.json"), "utf8")
    ).version
  console.log(
    "react " + version("react") + ", react-dom " + version("react-dom") +
      " (production builds)"
  )
}

const open = async (variant) => {
  const page = await browser.newPage()
  page.on("pageerror", (error) => console.error("page error:", error.message))
  // Cross-origin isolation gives performance.now() 5 µs steps instead of 100 µs.
  await page.route("http://localhost/", (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: {
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-embedder-policy": "require-corp"
      },
      body: "<!doctype html><html><body></body></html>"
    }))
  await page.goto("http://localhost/")
  await page.addScriptTag({ content: bundleOf(variant).code })
  return page
}

const rounds = Number(args.rounds)
const median = (values) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const stat = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)].toFixed(2) + " (" +
    sorted[0].toFixed(2) + "-" +
    sorted[sorted.length - 1].toFixed(2) + ")"
}
// One line's figures. With --base, a variant's figure is followed by its median's change against
// its base twin.
const cells = (list, valuesOf) =>
  list.map((v) => {
    const cell = v + " " + stat(valuesOf(v))
    if (args.base === undefined || !list.includes(v + "@" + args.base)) {
      return cell
    }
    const change = 100 *
      (median(valuesOf(v)) / median(valuesOf(v + "@" + args.base)) - 1)
    return cell + " " + (change < 0 ? "" : "+") + change.toFixed(1) + "%"
  }).join(" | ")

if (args.profile !== undefined) {
  const [variant, op] = args.profile.split(":")
  const page = await open(variant)
  const cdp = await page.context().newCDPSession(page)
  // The ops `render` and `hydrate` profile one phase of `ssr`.
  const ssr = op === "render" || op === "hydrate"
  if (ssr) {
    for (let i = 0; i < 3; i++) {
      await page.evaluate((v) => window.ssr(v), variant)
    }
  } else {await page.evaluate(([v, o]) => window.bench(v, o, 2, 2), [
      variant,
      op
    ])}
  await cdp.send("Profiler.enable")
  await cdp.send("Profiler.setSamplingInterval", { interval: 50 })
  const profiles = []
  cdp.on("Profiler.consoleProfileFinished", ({ profile, title }) => {
    if (!ssr || title === op) profiles.push(profile)
  })
  if (ssr) {
    for (let i = 0; i < 20; i++) {
      await page.evaluate((v) => window.ssr(v, true), variant)
    }
  } else {await page.evaluate(([v, o]) => window.bench(v, o, 0, 20, true), [
      variant,
      op
    ])}
  const file = path.join(
    process.cwd(),
    "scratchpad/rows-" + variant + "-" + op + ".cpuprofile"
  )
  fs.writeFileSync(file, JSON.stringify(profiles.at(-1)))
  // The profile's line numbers are this bundle's.
  fs.writeFileSync(file.replace(/cpuprofile$/, "bundle.js"), bundleOf(variant).code)
  const self = new Map()
  let total = 0
  for (const profile of profiles) {
    const dt = new Map(profile.nodes.map((node) => [node.id, 0]))
    for (let i = 0; i < profile.samples.length; i++) {
      dt.set(
        profile.samples[i],
        dt.get(profile.samples[i]) + (profile.timeDeltas[i] ?? 0)
      )
    }
    for (const node of profile.nodes) {
      const name = (node.callFrame.functionName || "(anonymous)") + " " +
        node.callFrame.lineNumber
      if (
        node.callFrame.functionName === "(idle)" ||
        node.callFrame.functionName === "(program)"
      ) continue
      self.set(name, (self.get(name) ?? 0) + dt.get(node.id))
      total += dt.get(node.id)
    }
  }
  console.log(
    "wrote the last step's profile to " + file + "; self time over " +
      profiles.length + " steps, " +
      (total / 1000).toFixed(1) + " ms busy:"
  )
  for (
    const [name, time] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 40)
  ) {
    console.log(
      (time / 1000).toFixed(2).padStart(9) + " ms  " +
        (100 * time / total).toFixed(1).padStart(5) + "%  " + name
    )
  }
  await browser.close()
  process.exit(0)
}

const only = args["memory-only"]
  ? "memory"
  : args["time-only"]
  ? "time"
  : args["ssr-only"]
  ? "ssr"
  : undefined

if (only === undefined || only === "time") {
  const page = await open(variants[0])
  const ops = args.ops?.split(",") ?? await page.evaluate(() => window.opNames)
  await page.close()
  const results = Object.fromEntries(
    variants.map((v) => [v, Object.fromEntries(ops.map((op) => [op, []]))])
  )
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < variants.length; i++) {
      const variant = variants[(i + round) % variants.length]
      for (const op of ops) {
        const page = await open(variant)
        const big = op === "create10k"
        results[variant][op].push(
          await page.evaluate(([v, o, w, r]) => window.bench(v, o, w, r), [
            nameOf(variant),
            op,
            big ? 1 : 2,
            big ? 3 : 9
          ])
        )
        await page.close()
      }
    }
  }
  console.log("times: " + rounds + " rounds, median (min-max) ms")
  for (const op of ops) {
    console.log(
      op.padEnd(11),
      cells(variants, (v) => results[v][op])
    )
  }
}

if (only === undefined || only === "memory") {
  const keys = ["ready", "1k", "replace", "cycle", "10k"]
  const results = Object.fromEntries(
    variants.map((v) => [v, Object.fromEntries(keys.map((k) => [k, []]))])
  )
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < variants.length; i++) {
      const variant = variants[(i + round) % variants.length]
      const page = await open(variant)
      const cdp = await page.context().newCDPSession(page)
      const heap = async (key) => {
        for (let j = 0; j < 3; j++) {
          await cdp.send("HeapProfiler.collectGarbage")
        }
        const { usedSize } = await cdp.send("Runtime.getHeapUsage")
        results[variant][key].push(usedSize / 1024 / 1024)
      }
      await page.evaluate((v) => window.memory.mount(v), nameOf(variant))
      await heap("ready")
      await page.evaluate(() => window.memory.run(1000))
      await heap("1k")
      await page.evaluate(() => window.memory.replace(1000, 5))
      await heap("replace")
      await page.evaluate(() => window.memory.cycle(1000, 5))
      await heap("cycle")
      await page.evaluate(() => window.memory.run(10000))
      await heap("10k")
      await page.evaluate(() => window.memory.close())
      await page.close()
    }
  }
  console.log("memory: " + rounds + " rounds, median (min-max) MiB")
  for (const key of keys) {
    console.log(
      key.padEnd(11),
      cells(variants, (v) => results[v][key])
    )
  }
  if (results.plain !== undefined && results.component !== undefined) {
    // What a row component costs over the same row as plain elements.
    const bytes =
      (median(results.component["10k"]) - median(results.plain["10k"])) * 1024 *
      1024 / 10000
    console.log(
      "per row component, over a plain row at 10k: " + Math.round(bytes) +
        " bytes"
    )
  }
}

const ssrVariants = variants.filter((v) => !isReact(v))
if ((only === undefined || only === "ssr") && ssrVariants.length > 0) {
  const keys = ["render", "hydrate"]
  const first = Object.fromEntries(ssrVariants.map((v) => [v, []]))
  const results = Object.fromEntries(
    ssrVariants.map((v) => [v, Object.fromEntries(keys.map((k) => [k, []]))])
  )
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < ssrVariants.length; i++) {
      const variant = ssrVariants[(i + round) % ssrVariants.length]
      const page = await open(variant)
      const fixture = await page.evaluate(
        (v) => window.renderTable(v),
        nameOf(variant)
      )
      const client = await open(variant)
      first[variant].push(
        await client.evaluate(([v, f]) => window.hydrateTable(v, f), [
          nameOf(variant),
          fixture
        ])
      )
      await client.close()
      const runs = []
      for (let j = 0; j < 11; j++) {
        runs.push(await page.evaluate((v) => window.ssr(v), nameOf(variant)))
      }
      for (const key of keys) {
        results[variant][key].push(median(runs.slice(2).map((run) => run[key])))
      }
      await page.close()
    }
  }
  console.log(
    "first-hydrate, 1k rows (fresh client page):",
    cells(ssrVariants, (v) => first[v]),
    "ms"
  )
  console.log(
    "warm server rendering, 1k rows: " + rounds + " rounds, median (min-max) ms"
  )
  for (const key of keys) {
    console.log(
      key.padEnd(11),
      cells(ssrVariants, (v) => results[v][key])
    )
  }
}
await browser.close()
