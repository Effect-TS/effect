---
"effect": minor
---

`McpServer.registerToolkit` and `McpServer.toolkit` now return a tool whose success JSON Schema has a top-level `type: "string"`, such as `Schema.String`, as one plain-text block on every protocol revision, without `outputSchema` or `structuredContent`.

On 2026-07-28, clients that read the string from `structuredContent` must migrate:

- `McpClient.callTool({ schema })` now fails validation for these tools. Omit `schema`, check `isError`, and read the text block on success.
- With `toModelOutput`, the content is the model output, which may hold several or non-text blocks, or text that differs from the result. Tools whose clients need the typed value should wrap it in a `Schema.Struct`.
