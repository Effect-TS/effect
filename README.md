# Effect

Effect is a comprehensive ecosystem for building reliable, production-grade software in TypeScript. It combines a rich standard library, a powerful runtime, and a growing collection of application frameworks, all built around a single, composable programming model.

From everyday data transformations to distributed systems, Effect gives you the tools to tackle complexity at every scale.

Start with a single function or build your entire application with Effect.

[Documentation](https://effect.website) · [API reference](https://effect.website/docs/v4/api/effect) · [Discord](https://discord.gg/effect-ts) · [Issues](https://github.com/Effect-TS/effect/issues)

```sh
npm install effect
```

## Explore the ecosystem

| Area                | What’s in Effect                                                        |
| ------------------- | ----------------------------------------------------------------------- |
| Applications        | HTTP APIs, command-line tools, AI, reactive state, and user interfaces  |
| Distributed systems | RPC, clustering, durable workflows, and event logs                      |
| Data and I/O        | SQL, HTTP clients, sockets, file systems, and child processes           |
| Runtime             | Concurrency, cancellation, resource management, scheduling, and streams |
| Foundations         | Data structures, schemas, pattern matching, typed errors, and services  |

## Packages

<details>
<summary>Browse all packages and API references</summary>

| Package                                                               | Description                                              | API Reference                                                      |
| --------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------ |
| [`effect`](packages/effect)                                           | The core package                                         | [docs](https://effect.website/docs/v4/api/effect)                  |
| [`@effect/platform-browser`](packages/platform/browser)               | Platform services for the browser                        | [docs](https://effect.website/docs/v4/api/platform-browser)        |
| [`@effect/platform-bun`](packages/platform/bun)                       | Platform services for [Bun](https://bun.sh)              | [docs](https://effect.website/docs/v4/api/platform-bun)            |
| [`@effect/platform-deno`](packages/platform/deno)                     | Platform services for [Deno](https://deno.com)           | [docs](https://effect.website/docs/v4/api/platform-deno)           |
| [`@effect/platform-node`](packages/platform/node)                     | Platform services for [Node.js](https://nodejs.org)      | [docs](https://effect.website/docs/v4/api/platform-node)           |
| [`@effect/platform-node-shared`](packages/platform/node-shared)       | Shared services for Node.js-compatible runtimes          | [docs](https://effect.website/docs/v4/api/platform-node-shared)    |
| [`@effect/sql-clickhouse`](packages/sql/clickhouse)                   | SQL client for [ClickHouse](https://clickhouse.com)      | [docs](https://effect.website/docs/v4/api/sql-clickhouse)          |
| [`@effect/sql-d1`](packages/sql/d1)                                   | SQL client for Cloudflare D1                             | [docs](https://effect.website/docs/v4/api/sql-d1)                  |
| [`@effect/sql-libsql`](packages/sql/libsql)                           | SQL client for libSQL                                    | [docs](https://effect.website/docs/v4/api/sql-libsql)              |
| [`@effect/sql-mssql`](packages/sql/mssql)                             | SQL client for Microsoft SQL Server                      | [docs](https://effect.website/docs/v4/api/sql-mssql)               |
| [`@effect/sql-mysql2`](packages/sql/mysql2)                           | SQL client for MySQL                                     | [docs](https://effect.website/docs/v4/api/sql-mysql2)              |
| [`@effect/sql-pg`](packages/sql/pg)                                   | SQL client for PostgreSQL                                | [docs](https://effect.website/docs/v4/api/sql-pg)                  |
| [`@effect/sql-pglite`](packages/sql/pglite)                           | SQL client for [PGlite](https://pglite.dev)              | [docs](https://effect.website/docs/v4/api/sql-pglite)              |
| [`@effect/sql-sqlite-bun`](packages/sql/sqlite-bun)                   | SQL client for SQLite via `bun:sqlite`                   | [docs](https://effect.website/docs/v4/api/sql-sqlite-bun)          |
| [`@effect/sql-sqlite-do`](packages/sql/sqlite-do)                     | SQL client for Cloudflare Durable Objects SQLite         | [docs](https://effect.website/docs/v4/api/sql-sqlite-do)           |
| [`@effect/sql-sqlite-node`](packages/sql/sqlite-node)                 | SQL client for SQLite via `node:sqlite`                  | [docs](https://effect.website/docs/v4/api/sql-sqlite-node)         |
| [`@effect/sql-sqlite-react-native`](packages/sql/sqlite-react-native) | SQL client for SQLite in React Native                    | [docs](https://effect.website/docs/v4/api/sql-sqlite-react-native) |
| [`@effect/sql-sqlite-wasm`](packages/sql/sqlite-wasm)                 | SQL client for SQLite compiled to WebAssembly            | [docs](https://effect.website/docs/v4/api/sql-sqlite-wasm)         |
| [`@effect/ai-amazon-bedrock`](packages/ai/amazon-bedrock)             | Amazon Bedrock provider for the Effect AI modules        | [docs](https://effect.website/docs/v4/api/ai-amazon-bedrock)       |
| [`@effect/ai-anthropic`](packages/ai/anthropic)                       | Anthropic provider for the Effect AI modules             | [docs](https://effect.website/docs/v4/api/ai-anthropic)            |
| [`@effect/ai-openai`](packages/ai/openai)                             | OpenAI provider for the Effect AI modules                | [docs](https://effect.website/docs/v4/api/ai-openai)               |
| [`@effect/ai-cloudflare`](packages/ai/cloudflare)                     | Cloudflare decision provider for the Effect AI modules   | [docs](https://effect.website/docs/v4/api/ai-cloudflare)           |
| [`@effect/ai-typesafe`](packages/ai/typesafe)                         | TypeSafe decision provider for the Effect AI modules     | [docs](https://effect.website/docs/v4/api/ai-typesafe)             |
| [`@effect/ai-openai-compat`](packages/ai/openai-compat)               | OpenAI-compatible API provider for the Effect AI modules | [docs](https://effect.website/docs/v4/api/ai-openai-compat)        |
| [`@effect/ai-openrouter`](packages/ai/openrouter)                     | OpenRouter provider for the Effect AI modules            | [docs](https://effect.website/docs/v4/api/ai-openrouter)           |
| [`@effect/chat-slack`](packages/chat/slack)                           | Slack adapter for `effect/chat`                          | [docs](https://effect.website/docs/v4/api/chat-slack)              |
| [`@effect/chat-whatsapp`](packages/chat/whatsapp)                     | WhatsApp Cloud API adapter for `effect/chat`             | [docs](https://effect.website/docs/v4/api/chat-whatsapp)           |
| [`@effect/chat-discord`](packages/chat/discord)                       | Discord adapter for `effect/chat`                        | [docs](https://effect.website/docs/v4/api/chat-discord)            |
| [`@effect/chat-telegram`](packages/chat/telegram)                     | Telegram Bot API adapter for `effect/chat`               | [docs](https://effect.website/docs/v4/api/chat-telegram)           |
| [`@effect/chat-teams`](packages/chat/teams)                           | Microsoft Teams adapter for `effect/chat`                | [docs](https://effect.website/docs/v4/api/chat-teams)              |
| [`@effect/atom-react`](packages/atom/react)                           | React bindings for Effect Atom                           | [docs](https://effect.website/docs/v4/api/atom-react)              |
| [`@effect/atom-solid`](packages/atom/solid)                           | SolidJS bindings for Effect Atom                         | [docs](https://effect.website/docs/v4/api/atom-solid)              |
| [`@effect/atom-vue`](packages/atom/vue)                               | Vue bindings for Effect Atom                             | [docs](https://effect.website/docs/v4/api/atom-vue)                |
| [`@effect/ui-devtools`](packages/ui/devtools)                         | Inspector, overlay and MCP server for `effect/ui` apps   | [docs](https://effect.website/docs/v4/api/ui-devtools)             |
| [`@effect/ui-native`](packages/ui/native)                             | React Native host for `effect/ui` (experimental)         | [docs](https://effect.website/docs/v4/api/ui-native)               |
| [`@effect/ui-opentui`](packages/ui/opentui)                           | OpenTUI terminal host for `effect/ui` (experimental)     | [docs](https://effect.website/docs/v4/api/ui-opentui)              |
| [`@effect/opentelemetry`](packages/opentelemetry)                     | [OpenTelemetry](https://opentelemetry.io) integration    | [docs](https://effect.website/docs/v4/api/opentelemetry)           |
| [`@effect/vitest`](packages/vitest)                                   | Helpers for testing with [Vitest](https://vitest.dev)    | [docs](https://effect.website/docs/v4/api/vitest)                  |
| [`@effect/docgen`](packages/tools/docgen)                             | Documentation generator for Effect projects              | [docs](https://effect.website/docs/v4/api/docgen)                  |
| [`@effect/doctest`](packages/tools/doctest)                           | Runs JSDoc examples as Vitest tests                      | [docs](https://effect.website/docs/v4/api/doctest)                 |
| [`@effect/openapi-generator`](packages/tools/openapi-generator)       | Generate Effect code from OpenAPI specifications         | [docs](https://effect.website/docs/v4/api/openapi-generator)       |
| [`@effect/graphql-generator`](packages/tools/graphql-generator)       | Generate Effect code from GraphQL documents              | [docs](https://effect.website/docs/v4/api/graphql-generator)       |
| [`@effect/dprint`](packages/tools/dprint)                             | dprint plugin that stacks chains and groups imports      | [docs](packages/tools/dprint#readme)                               |

</details>

## Development environment

The repository ships a [devenv](https://devenv.sh) environment (`devenv.nix`) with the toolchain used for development: Node.js, pnpm, Bun, Deno, Rust, Python, and `lld`. It is optional. Any setup with Node.js and the `pnpm` version from `packageManager` also works.

1. [Install devenv](https://devenv.sh/getting-started/) (requires Nix).
2. Enter the environment with `devenv shell`, then run `pnpm install`.

To activate it automatically when you `cd` into the repository, add the shell hook once (shown for zsh; bash and fish are also supported, see [auto activation](https://devenv.sh/auto-activation/)) and trust the project:

```sh
echo 'eval "$(devenv hook zsh)"' >> ~/.zshrc
devenv allow
```

## Long-term support

Effect 4.x is a long-term support (LTS) release with at least three years of bug and security fixes. After the next major release, we provide bug fixes for one year and security fixes for two years.

Stable APIs reserve breaking changes for major releases. APIs marked unstable may change in minor releases, and experimental APIs may change in patch releases.

## Community and support

- Ask questions on [Discord](https://discord.gg/effect-ts) or [report an issue](https://github.com/Effect-TS/effect/issues).
- Find [community events](https://effect.website/community-hub) and [jobs](https://effect.website/effect-jobs), or follow Effect on [X](https://x.com/EffectTS_), [Bluesky](https://bsky.app/profile/effect-ts), and [LinkedIn](https://www.linkedin.com/company/effect-ts).
- [Email the maintainers](mailto:contact@effectful.co) to share feedback or discuss production support. Our [adoption partners](https://effect.website/adoption-partners) offer implementation, consulting, training, and commercial support.

<!-- Use a static Shields badge because pkg.pr.new's dynamic badge times out while counting this repository's releases. -->

[![pkg.pr.new](https://img.shields.io/badge/pkg.pr.new-Effect--TS%2Feffect-black)](https://pkg.pr.new/~/Effect-TS/effect)

## License

[MIT](LICENSE)
