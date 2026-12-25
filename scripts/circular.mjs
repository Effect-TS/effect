/* oxlint-disable no-undef */
import * as glob from "glob"
import madge from "madge"

const check = (graph) => {
  const circular = graph.circular()
  if (circular.length) {
    console.error("Circular dependencies found")
    console.error(circular)
    process.exit(1)
  }
}

// Effect UI apps let slices import each other, so a slice can use another
// that also uses it. Only a cycle between files is an error. Type imports
// count here: the examples are also the reference for where code goes.
check(await madge(
  glob.globSync(["examples/ui/*/src/**/*.ts", "ai-docs/src/90_ui/fixtures/**/*.ts"]),
  { baseDir: process.cwd() }
))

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
