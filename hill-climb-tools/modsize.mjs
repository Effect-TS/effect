// Minified and gzip bytes of single modules, unbundled.
import { createRequire } from "node:module"
import * as fs from "node:fs"
import * as path from "node:path"
import { gzipSync } from "node:zlib"
const require = createRequire(path.resolve("packages/effect/package.json"))
const { transformSync } = require("esbuild")
for (const file of process.argv.slice(2)) {
  const code = transformSync(fs.readFileSync(file, "utf8"), { loader: "ts", minify: true, format: "esm", target: "es2023", define: { "process.env.NODE_ENV": "\"production\"" } }).code
  console.log(file, code.length, gzipSync(code, { level: 9 }).length)
}
