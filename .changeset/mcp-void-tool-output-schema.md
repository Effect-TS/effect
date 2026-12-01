---
"effect": patch
---

Omit `outputSchema` from `McpServer.registerToolkit` tool listings when the success schema encodes only absent results, such as `Schema.Void` or `Schema.Undefined`. This prevents MCP clients from rejecting successful calls that return no `structuredContent`.
