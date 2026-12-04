// Runs the built plugin.wasm ahead of dprint-plugin-typescript with the dprint
// CLI: one pass must give the final output, which `dprint check` then accepts.
import { execFileSync } from "node:child_process"
import * as Assert from "node:assert/strict"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"

const input = `import { Effect } from "effect/Effect"
import { local } from "./local.ts"
import { Array } from "effect/Array"
import { Race } from "#domain"

export const view = h.div.class("a").children(h.span.class("b").children("c"))
`

// Imports grouped and chains stacked.
const both = `import { Array } from "effect/Array"
import { Effect } from "effect/Effect"

import { Race } from "#domain"

import { local } from "./local.ts"

export const view = h.div
  .class("a")
  .children(
    h.span
      .class("b")
      .children("c")
  )
`

// `overrides` turns chain stacking off for tests.
const grouped = `import { Array } from "effect/Array"
import { Effect } from "effect/Effect"

import { Race } from "#domain"

import { local } from "./local.ts"

export const view = h.div.class("a").children(h.span.class("b").children("c"))
`

// `associations` leaves skipped files to the TypeScript plugin alone.
const typescript = `import { Race } from "#domain"
import { Array } from "effect/Array"
import { Effect } from "effect/Effect"
import { local } from "./local.ts"

export const view = h.div.class("a").children(h.span.class("b").children("c"))
`

const files = { "view.ts": both, "view.test.ts": grouped, "skipped/view.ts": typescript }
const directory = Fs.mkdtempSync(Path.join(Os.tmpdir(), "effect-dprint-"))
try {
  Fs.writeFileSync(
    Path.join(directory, "dprint.json"),
    JSON.stringify({
      lineWidth: 80,
      typescript: { semiColons: "asi", quoteStyle: "alwaysDouble", trailingCommas: "never" },
      effect: {
        associations: ["**/*.ts", "!skipped/**"],
        overrides: { files: ["**/*.test.ts"], stackChains: false }
      },
      plugins: [
        Path.join(import.meta.dirname, "..", "plugin.wasm"),
        "https://plugins.dprint.dev/typescript-0.93.4.wasm"
      ]
    })
  )
  for (const name of Object.keys(files)) {
    Fs.mkdirSync(Path.dirname(Path.join(directory, name)), { recursive: true })
    Fs.writeFileSync(Path.join(directory, name), input)
  }
  const dprint = (...args) => execFileSync("dprint", args, { cwd: directory, stdio: "inherit" })
  dprint("fmt", "--skip-stable-format")
  for (const [name, expected] of Object.entries(files)) {
    Assert.equal(Fs.readFileSync(Path.join(directory, name), "utf8"), expected, name)
  }
  dprint("check")
} finally {
  Fs.rmSync(directory, { recursive: true, force: true })
}
