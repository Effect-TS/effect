import * as NativeVitest from "@effect/ui-native/node/NativeVitest"
import * as os from "node:os"
import * as path from "node:path"
import { defineConfig, mergeConfig, type ViteUserConfig } from "vitest/config"

const isDeno = process.versions.deno !== undefined
const isBun = process.versions.bun !== undefined
const isNode = typeof process !== "undefined" &&
  process.release.name === "node" &&
  !isDeno &&
  !isBun
const integrationTestsEnabled = process.env.EFFECT_INTEGRATION_TESTS === "1"
// Set EFFECT_MSSQL_INTEGRATION_TESTS=0 to skip only the MSSQL integration tests.
const mssqlIntegrationTestsDisabled = integrationTestsEnabled && process.env.EFFECT_MSSQL_INTEGRATION_TESTS === "0"
const clusterTestsEnabled = process.env.EFFECT_CLUSTER_TESTS === "1"
// Set EFFECT_UI_TESTS=0 to skip the effect/ui suites, so CI can run them in a
// process of their own and keep each run's memory within its runner.
const uiTestsEnabled = process.env.EFFECT_UI_TESTS !== "0"

const project = (
  name: string,
  directory: string,
  include: boolean = true,
  config: ViteUserConfig = {},
  projectExclude?: ReadonlyArray<string>,
  projectInclude?: ReadonlyArray<string>
) => {
  if (!include) {
    return []
  }

  const cfg = mergeConfig({
    root: directory,
    test: { name }
  }, config)

  const merged = mergeConfig(shared, cfg)
  if (projectExclude !== undefined) {
    merged.test!.exclude = [...projectExclude]
  }
  if (projectInclude !== undefined) {
    merged.test!.include = [...projectInclude]
  }
  return [merged]
}

export const exclude = [
  "**/.*/**",
  "**/node_modules/**",
  "**/dist/**",
  "**/benchmark/**",
  "**/bundle/**",
  "**/typetest/**",
  "**/coverage/**",
  "**/test/utils/**",
  "**/test/cluster-integration/**",
  ...(!uiTestsEnabled ? ["**/test/ui/**"] : []),
  ...(!integrationTestsEnabled ? ["**/*.integration.test.{ts,tsx}"] : []),
  "**/*.d.ts",
  "**/*.config.*",
  "**/vitest.*"
]

// Each of these files needs its own module graph: the schema suites install
// compilers into the global registry, which cannot be undone, and the
// effect/ui/kit suites leave DOM state behind that breaks later kit files.
const effectIsolatedTests = [
  "test/schema/HMR.test.ts",
  "test/schema/SchemaAOTCompiler*.test.ts",
  "test/schema/SchemaCompiler*.test.ts",
  "test/schema/SchemaJITCompiler*.test.ts",
  "test/ui/kit/**/*.test.ts"
]

const shared: ViteUserConfig = {
  optimizeDeps: {
    exclude: ["bun:sqlite"]
  },
  server: {
    watch: {
      ignored: exclude
    }
  },
  resolve: {
    tsconfigPaths: true
  },
  test: {
    exclude,
    passWithNoTests: true,
    setupFiles: [path.join(import.meta.dirname, "vitest.setup.ts")],
    sequence: {
      concurrent: true
    },
    include: ["test/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      reporter: ["html"],
      reportsDirectory: "coverage",
      exclude
    }
  }
}

export default defineConfig({
  test: {
    passWithNoTests: true,
    // The shared cluster storage suite runs MSSQL alongside the other databases.
    ...(mssqlIntegrationTestsDisabled ? { testNamePattern: /^(?!.*SqlMessageStorage > mssql > )/ } : {}),
    projects: [
      ...project("scripts", "scripts", true, {}, undefined, ["codemods/jsdoc.test.ts"]),
      // Node reuses workers across effect test files, which skips re-importing
      // the effect module graph for every file.
      ...project(
        "effect",
        "packages/effect",
        true,
        { test: { isolate: !isNode } },
        [
          ...exclude,
          ...effectIsolatedTests,
          ...(isBun
            ? [
              // These tests assert Node-specific Web API or stack trace behavior.
              "test/reactivity/Atom.test.ts",
              "test/schema/Schema.test.ts",
              "test/schema/SchemaGetter.test.ts",
              "test/schema/toCodec.test.ts",
              "test/schema/toDifferJsonPatch.test.ts",
              "test/http/HttpEffect.test.ts",
              "test/http/HttpServerRequest.test.ts"
            ]
            : [])
        ]
      ),
      // Vitest starts one Vite server per project, and each keeps its own
      // transformed copy of every module its tests reach, including the effect
      // sources. Packages that need no config of their own share this project so
      // those copies are held once.
      ...project(
        "packages",
        ".",
        true,
        {},
        undefined,
        [
          "packages/ai/amazon-bedrock",
          "packages/ai/anthropic",
          "packages/ai/cloudflare",
          "packages/ai/openai",
          "packages/ai/typesafe",
          "packages/ai/openai-compat",
          "packages/ai/openrouter",
          "packages/chat/slack",
          "packages/chat/whatsapp",
          "packages/chat/teams",
          "packages/chat/telegram",
          "packages/opentelemetry",
          ...(isBun ? ["packages/platform/bun"] : []),
          ...(isDeno ? ["packages/platform/deno"] : []),
          ...(isNode ? ["packages/platform/node-shared"] : []),
          "packages/vitest",
          "packages/sql/clickhouse",
          ...(!isDeno ? ["packages/sql/d1"] : []),
          "packages/sql/libsql",
          "packages/sql/pg",
          "packages/sql/pglite",
          "packages/sql/sqlite-bun",
          ...(isNode || isDeno ? ["packages/sql/sqlite-node"] : []),
          "packages/sql/sqlite-react-native",
          "packages/sql/sqlite-wasm",
          ...(isNode ? ["packages/tools/ai-codegen"] : []),
          "packages/tools/api-diff",
          "packages/tools/doctest",
          "packages/tools/docgen",
          "packages/tools/jsdocs",
          "packages/tools/npm-promote",
          "packages/tools/openapi-generator",
          "packages/tools/graphql-generator",
          ...(isNode ? ["packages/tools/utils"] : []),
          "packages/tools/oxc"
        ].map((directory) => `${directory}/test/**/*.test.{ts,tsx}`)
      ),
      // The shared "**/bundle/**" exclude would match this package from the repository root.
      ...project("@effect/bundle", "packages/tools/bundle"),
      ...project("effect-isolated", "packages/effect", true, {}, undefined, effectIsolatedTests),
      // dfx imports `effect`, which has to be the same instance as the tests'
      // for things like `Redacted` to work, so vite resolves it too.
      ...project("@effect/chat-discord", "packages/chat/discord", true, {
        test: { server: { deps: { inline: ["dfx"] } } }
      }),
      ...project("@effect/atom-react", "packages/atom/react", true, {
        test: {
          environment: "jsdom",
          setupFiles: [path.join(import.meta.dirname, "packages/atom/react/vitest.setup.ts")]
        }
      }),
      ...project("@effect/atom-solid", "packages/atom/solid", true, {
        resolve: {
          conditions: ["browser"]
        },
        test: {
          environment: "jsdom"
        }
      }),
      ...project("@effect/atom-vue", "packages/atom/vue", true, {
        test: {
          environment: "happy-dom"
        }
      }),
      // The UI host packages run on Node: NativeVitest needs Node's module hooks and OpenTUI needs its FFI.
      ...project("@effect/ui-devtools", "packages/ui/devtools", isNode && uiTestsEnabled),
      ...project("@effect/ui-native", "packages/ui/native", isNode && uiTestsEnabled, {
        plugins: [NativeVitest.plugin()],
        // A setup file loading the kit, in order, checks that the plugin's
        // hooks are installed before any setup file runs.
        test: {
          setupFiles: ["test/utils/setup.ts"],
          sequence: { setupFiles: "list" }
        }
      }),
      ...project("@effect/ui-opentui", "packages/ui/opentui", isNode && uiTestsEnabled, {
        test: { execArgv: ["--experimental-ffi"] }
      }),
      ...project("@effect/platform-browser", "packages/platform/browser", true, {
        test: {
          environment: "happy-dom",
          // Bun interprets Node's --localstorage-file value as a module path.
          execArgv: isBun
            ? []
            : [
              "--localstorage-file",
              path.resolve(os.tmpdir(), `vitest-${process.pid}.localstorage`)
            ],
          setupFiles: [path.join(import.meta.dirname, "packages/platform/browser/vitest.setup.ts")]
        }
      }),
      ...project("@effect/platform-cloudflare", "packages/platform/cloudflare", !isDeno, {
        test: {
          setupFiles: [path.join(import.meta.dirname, "packages/platform/cloudflare/vitest.setup.ts")]
        }
      }),
      ...project("@effect/platform-node", "packages/platform/node", isNode),
      ...project(
        "cluster-integration",
        "packages/platform/node",
        isNode && clusterTestsEnabled,
        {
          test: {
            globalSetup: [
              path.join(import.meta.dirname, "packages/platform/node/test/cluster-integration/globalSetup.ts")
            ],
            include: ["test/cluster-integration/**/*.test.ts"],
            retry: 0,
            sequence: {
              concurrent: false
            },
            testTimeout: 60_000
          }
        },
        exclude.filter((path) => path !== "**/test/cluster-integration/**"),
        [
          "test/cluster-integration/**/*.test.ts"
        ]
      ),
      ...project(
        "@effect/sql-mssql",
        "packages/sql/mssql",
        true,
        {},
        mssqlIntegrationTestsDisabled ? [...exclude, "**/*.integration.test.{ts,tsx}"] : undefined
      ),
      ...project(
        "@effect/sql-mysql2",
        "packages/sql/mysql2",
        true,
        integrationTestsEnabled
          ? { test: { globalSetup: [path.join(import.meta.dirname, "packages/sql/mysql2/vitest.globalSetup.ts")] } }
          : {}
      ),
      ...project(
        "@effect/sql-sqlite-do",
        "packages/sql/sqlite-do",
        true,
        {},
        // Miniflare needs Node/Bun; keep the in-process client tests on Deno.
        isDeno ? [...exclude, "test/Miniflare.test.ts"] : undefined
      )
    ]
  }
})
