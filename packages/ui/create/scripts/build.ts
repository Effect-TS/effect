// Bundles the command and every example into dist/bin.js, one file with no
// dependencies, so `npm create effect-ui` installs nothing before it starts.
import * as Fs from "node:fs"
import * as Path from "node:path"
import { rolldown } from "rolldown"
import type { File } from "../src/Template.ts"
import { readTemplates } from "./templates.ts"

const directory = Path.resolve(import.meta.dirname, "..")
const manifest = JSON.parse(Fs.readFileSync(Path.join(directory, "package.json"), "utf8"))

// The tools every project gets are dev dependencies here, so they install and
// update with the repository's, at the versions its checks pass with. The
// formatter's scripts/stack-chains.mjs parses with rolldown.
const tools = Object.fromEntries(
  ["@effect/tsgo", "dprint", "oxlint", "oxlint-tsgolint", "rolldown", "typescript"].map((
    name
  ) => [name, manifest.devDependencies[name]])
)
const templates = readTemplates({ root: Path.resolve(directory, "../../.."), version: manifest.version, tools })

// Templates share files, such as the lint config, so each distinct content is
// written once and the templates refer to it by index.
const contents: Array<File> = []
const indexes = new Map<string, number>()
const indexed = templates.map((template) => ({
  ...template,
  files: Object.fromEntries(
    Object.entries(template.files).map(([file, content]) => {
      const key = JSON.stringify(content)
      if (!indexes.has(key)) indexes.set(key, contents.push(content) - 1)
      return [file, indexes.get(key)!]
    })
  )
}))

const entry = "\0create-effect-ui"
const bundle = await rolldown({
  input: entry,
  platform: "node",
  plugins: [{
    name: "entry",
    resolveId: (id) => id === entry ? id : undefined,
    load: (id) =>
      id === entry
        ? `import { main } from ${JSON.stringify(Path.join(directory, "src/main.ts"))}\n` +
          `const contents = ${JSON.stringify(contents)}\n` +
          `main(${JSON.stringify(indexed)}.map((template) => ({ ...template, files: Object.fromEntries(` +
          `Object.entries(template.files).map(([file, index]) => [file, contents[index]])) })), ` +
          `${JSON.stringify(manifest.version)})\n`
        : undefined
  }]
})
await bundle.write({
  file: Path.join(directory, "dist/bin.js"),
  format: "esm",
  minify: true,
  banner: "#!/usr/bin/env node"
})
console.log(`Built dist/bin.js with ${templates.length} examples`)
