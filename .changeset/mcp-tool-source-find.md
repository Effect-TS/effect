---
"effect": patch
---

Add an optional `find` to `McpServer.toolSource` and `McpServer.registerToolSource`, which lets the server reject `2026-07-28` tool calls whose `Mcp-Param-*` headers do not match the arguments.
