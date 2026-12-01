---
"effect": minor
---

`McpServer.registerToolkit` and `McpServer.toolkit` now return a tool whose success schema encodes to a string, such as `Schema.String`, as one plain-text block on every protocol revision, without `outputSchema` or `structuredContent`.

On 2026-07-28, clients that read the string from `structuredContent`, including `McpClient.callTool({ schema })`, must read `content[0].text` instead. To keep a typed result, wrap the string in a `Schema.Struct`.
