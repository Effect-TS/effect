---
"effect": patch
---

Omit `outputSchema` in `McpServer.registerToolkit` for tools whose encoded success schema is `Void` or `Undefined`, matching successful calls that return no `structuredContent`.
