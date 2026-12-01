---
"effect": minor
---

MCP Toolkit tools whose success JSON Schema has a top-level `type: "string"` now omit `outputSchema` and `structuredContent`, returning plain text by default or `toModelOutput` content when configured.
On 2026-07-28, clients of these tools must omit `schema` from `McpClient.callTool` and read `content` instead; see the [client migration guide](https://github.com/Effect-TS/effect/blob/v4/next-minor/packages/effect/MCP.md#migrate-clients-of-string-tools).
