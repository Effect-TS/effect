/* oxlint-disable no-undef */
import * as glob from "glob"
import madge from "madge"
import { dirname } from "node:path/posix"

const check = (graph) => {
  const circular = graph.circular()
  if (circular.length) {
    console.error("Circular dependencies found")
    console.error(circular)
    process.exit(1)
  }
}

// Two slices can depend on one another through different files without
// forming a file cycle. Check the graph with one node per slice.
const sliceFiles = glob.globSync([
  "examples/ui/*/src/*/*.ts",
  "ai-docs/src/90_ui/fixtures/*/*.ts"
], { ignore: ["**/{components,domain,kit,pages,server}/*.ts", "**/*.test.ts"] })
const slices = new Set(sliceFiles.map(dirname))
const modules = await madge(sliceFiles, { baseDir: process.cwd() })
const imports = {}
for (const [file, dependencies] of Object.entries(modules.obj())) {
  const from = dirname(file)
  if (!slices.has(from)) continue
  for (const dependency of dependencies) {
    const to = dirname(dependency)
    if (from === to || !slices.has(to)) continue
    imports[from] ??= []
    imports[from].push(to)
  }
}
check(await madge(imports))

check(await madge(
  glob.globSync(["packages/*/src/**/*.ts", "packages/ai/*/src/**/*.ts", "packages/chat/*/src/**/*.ts", "packages/platform/*/src/**/*.ts", "packages/ui/*/src/**/*.ts"], {
    ignore: [
      "packages/sql-sqlite-bun/**",
      "packages/experimental/src/EventLogServer/Cloudflare.ts"
    ]
  }),
  {
    detectiveOptions: {
      ts: {
        skipTypeImports: true
      }
    }
  }
))
