---
"effect": patch
---

Fix `McpServer` omitting `$defs` from tool input schemas on MCP protocol revisions 2024-11-05 and 2025-03-26, which left nested `$ref`s dangling.
