---
"effect": patch
---

Fix `McpTest.callTool` on MCP 2026-07-28 to expose paused tool calls as `McpSchema.InputRequired` and forward the input responses and request state on continuation.
