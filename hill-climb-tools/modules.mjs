// Minified bytes per input module of a bundle-size app, bundled with esbuild from the built dist.
import { createRequire } from "node:module"
import * as path from "node:path"
const require = createRequire(path.resolve("packages/effect/package.json"))
const { build } = require("esbuild")
const entry = process.argv[2]
const r = await build({ entryPoints: [entry], bundle: true, minify: true, format: "esm", platform: "browser", target: "es2023",
  define: { "process.env.NODE_ENV": "\"production\"" }, conditions: ["production"], write: false, metafile: true, logLevel: "error", outdir: "x" })
const out = Object.values(r.metafile.outputs)[0]
console.log("total", out.bytes)
for (const [k, v] of Object.entries(out.inputs).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput).slice(0, Number(process.argv[3] ?? 30))) console.log(v.bytesInOutput, k)
