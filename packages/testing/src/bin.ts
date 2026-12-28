#!/usr/bin/env node
import * as Module from "node:module"
import { importRuntime } from "./internal/runtimeImports.ts"

// Node keeps what it compiled, types stripped from TypeScript sources among
// it, in a cache on disk (`NODE_COMPILE_CACHE`, or a directory of the system's
// temporary directory), as `tsc` does: without it every start strips and
// compiles the runner's modules again (about half a second). The cache serves
// the modules loaded after this call, so the others are imported below it.
// Bun's call does nothing, and Deno has none.
Module.enableCompileCache?.()

const { NodeRuntime, NodeServices, Effect, readFileSync, Cli } = await importRuntime(async () => {
  const [NodeRuntime, NodeServices, Effect, fs, Cli] = await Promise.all([
    import("@effect/platform-node/NodeRuntime"),
    import("@effect/platform-node/NodeServices"),
    import("effect/Effect"),
    import("node:fs"),
    import("./Cli.ts")
  ])
  const { readFileSync } = fs
  return { NodeRuntime, NodeServices, Effect, readFileSync, Cli }
})

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  readonly version: string
}

// Node normally writes new entries on exit. Publish the host's compiled
// modules before the first workers start so they can reuse the same cache.
Module.flushCompileCache?.()

Cli.run({ version }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
