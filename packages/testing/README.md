# @effect/testing

Run Effect tests with the `etest` command. Test files export a tree of suites and tests. The runner loads each file in a worker and can write machine-readable reports for CI.

## Run a test

Use Node 22.19 or later and an ES module project. Install matching versions of the Effect packages.

```sh
npm install effect @effect/platform-node
npm install --save-dev @effect/testing
```

Create `etest.config.ts` in the project root.

```ts
import { TestConfig } from "effect/testing/runner"

export default TestConfig.make({
  projects: [{ name: "unit", files: "test/**/*.etest.ts" }]
})
```

Save this test as `test/math.etest.ts`.

```ts
import { Effect } from "effect"
import { Assert, Test } from "effect/testing"

export default Test.root("math")([
  Test.test("adds two numbers")(Effect.sync(() => Assert.strictEquals(2 + 3, 5)))
])
```

Run `npx etest` from the project directory. The runner finds the first `etest.config.ts`, `.mts`, `.js` or `.mjs` in the current directory or a parent. Use `--config` for another path. File patterns are relative to the configuration directory.

## Select tests and report results

```sh
npx etest math --bail 1
npx etest --project unit --tree
npx etest --report run.json --junit results.xml
npx etest --rerun run.json
npx etest --format jsonl
npx etest --help
```

A path fragment such as `math` selects matching files. Use `--name` to match test labels. A single file expands automatically. Use `--tree` to expand several files. The process exits with 0 for success, 1 for test, suite or file failures, and 2 for invalid arguments or configuration.

The JSON report records a completed run. If it contains failures, `--rerun` selects them with their recorded seeds. Pass a saved property or model replay token to the check's `replay` option to follow the minimized path. JSONL streams individual events to stdout. It requires workers with isolated stdout, such as Node processes and threads. Use child processes on Bun before 1.4, or when code writes directly to file descriptor 1. Threads share process file descriptors even when their JavaScript streams are piped. Configuration modules must also leave stdout clear. JSONL cannot be used as a saved run.

Run one shard per CI job and collect both reports before merging. Preserve the reports even when a job exits with 1.

```sh
npx etest --shard 1/2 --report first.json
npx etest --shard 2/2 --report second.json
npx etest merge first.json second.json --report merged.json --junit merged.xml --github
```

## Workers and optional adapters

Each file gets a fresh child process and native imports by default. Choose one of three built-in environments. Omit `environment` or use `"node"` for the runtime’s own globals. Set `environment: "@effect/testing/environments/jsdom"` or `environment: "@effect/testing/environments/happy-dom"` for browser globals and install the matching optional peer. All three work without a project environment module. The jsdom 30.0.1 peer requires Node `^22.22.2 || ^24.15.0 || >=26.0.0`. Install `vite` independently for aliases, plugins, JSX and other transforms.

```ts
import { WorkerEntry } from "@effect/testing"
import * as ViteTestLoader from "@effect/testing/ViteTestLoader"
import { TestConfig } from "effect/testing/runner"

export default TestConfig.make({
  projects: [
    { name: "unit", files: "test/**/*.etest.ts" },
    {
      name: "web",
      files: "test/**/*.dom.tsx",
      workers: WorkerEntry.layer({ platform: "threads", environment: "@effect/testing/environments/jsdom" }),
      loader: ViteTestLoader.layerConfig()
    }
  ]
})
```

| Platform              | Node globals    | happy-dom       | jsdom           | Worker setup |
| --------------------- | --------------- | --------------- | --------------- | ------------ |
| `processes` (default) | Native and Vite | Native and Vite | Native and Vite | Yes          |
| `threads`             | Native and Vite | Native and Vite | Native and Vite | Yes          |
| `in-process`          | Native and Vite | Unsupported     | Unsupported     | No           |

Use `WorkerEntry.layer({ platform: "in-process" })` only for trusted tests. These tests share the host's globals, native modules and output. A fresh logical worker cannot reset those globals or interrupt a synchronous loop. The in-process option excludes DOM environments, setup modules and worker startup timeouts. TypeScript checks these restrictions and JavaScript callers get an error before a worker starts.

For a custom environment, point the worker at a module in your project. The module default exports a self-contained Effect Layer. For example, install the optional `jsdom` peer and set your app's origin.

```ts
// environment.ts
import type { WorkerEntry } from "@effect/testing"
import { layer } from "@effect/testing/Jsdom"

export default layer({ url: "https://app.test/" }) satisfies WorkerEntry.Environment
```

```ts
// In your project config
workers: WorkerEntry.layer({
  environment: new URL("./environment.ts", import.meta.url),
  setup: [new URL("./setup.ts", import.meta.url)]
})
```

The worker imports the environment natively and builds its Layer. It then imports and builds each optional setup Layer in order. This lets setup use the environment's globals even at module scope. Test evaluation comes last. The host can transform the test entry earlier. Configuration, environment and setup modules must run without Vite transforms.

```ts
// setup.ts
import { Effect, Layer } from "effect"

export default Layer.effectDiscard(Effect.sync(() => {
  document.documentElement.lang = "en"
}))
```

The built-in modules and third-party environments use the same contract. Package names resolve from the worker using native import conditions. If a package is only visible from your configuration, pass `new URL(import.meta.resolve("my-test-environment"))`. Use URLs for relative paths. The bare names `"jsdom"` and `"happy-dom"` refer to the DOM libraries themselves and do not select an environment.

The worker checks the default export at startup. Import and acquisition failures identify the environment or setup module in the file failure, including in the JSON report. Use `satisfies WorkerEntry.Environment` in your module to check for missing Layer dependencies at compile time. Layers release in reverse order on graceful shutdown. With `isolate: false`, files can share globals and evaluated modules within one project on a reused worker. Use the default isolation on threads or processes for a fresh module graph.

Use native loading for filenames containing a literal `?` or `#`. The Vite loader rejects those paths because Vite treats the delimiters as part of a module request. A file URL can carry an intentional query.

Vite uses the `ssr` environment by default. Selecting a DOM changes globals only. Configure resolution conditions in Vite if a package exposes browser-specific exports. Externalized modules and their dependencies use native imports. Use `@effect/testing/ViteServer` to share a server. Workers load Vite's module runner on demand and assume a stable graph during a run.

To start reusable Node processes while Vite configures a private server, set `NODE_ENV=test` before launching `etest` and spread the pair into a project.

```ts
import { layerConfig, prewarm } from "@effect/testing/ViteTestLoader"
import { TestConfig } from "effect/testing/runner"

export default TestConfig.make({
  projects: [{ name: "unit", files: "test/**/*.etest.ts", ...prewarm(layerConfig()) }]
})
```

This sets `isolate: false`, so files on the same worker share globals and evaluated modules. The runner waits for Vite before opening snapshot stores or loading files. It replaces a process if configuration changes its inherited environment. Use ordinary `layerConfig()` if plugins change other launch inputs or the project needs isolation, a worker environment or setup. Without `NODE_ENV`, with Node flags or `NODE_OPTIONS`, or on Bun or Deno, the pair waits for configuration before starting workers.

For a custom transform, supply a `TestLoader.Loader` layer as the project loader and a setup layer providing `TestLoader.Evaluator`. Give the fetched code and evaluator the same `format` name. The worker checks it before evaluation. Use `WorkerEntry.node` when configuring the platform directly.

Run `npx etest mcp` to serve test commands over MCP on standard input and output. The server reserves stdout for protocol messages and redirects worker streams to stderr. Files configured with shared stdout fail before evaluation.

## Links

- [Website](https://effect.website): documentation, guides, and news.
- [Reference](https://effect.website/docs/v4/api/testing): API documentation for this package.
- [Discord](https://discord.gg/effect-ts): ask questions, share what you're building, and talk to the core team.
- [Community](https://effect.website/community-hub): meetups and events, or bring Effect to your own.
- [Issues](https://github.com/Effect-TS/effect/issues): bug reports and feature requests.

## Let's talk

Whether your team is considering Effect, rolling it out, or already running it in production, we'd love to hear from you: what you're building, what works, and what you need from Effect next.

- **Talk to the maintainers.** Introduce your team on [Discord](https://discord.gg/effect-ts) or email [contact@effectful.co](mailto:contact@effectful.co). We're happy to connect privately on Slack or Discord for feedback and help with adoption.
- **Production support.** We're exploring how to better support teams running Effect in production. If your organization has specific support needs, let's discuss them.
- **Adoption help.** Our [adoption partners](https://effect.website/adoption-partners) offer implementation, consulting, team extension, training, and commercial support.
