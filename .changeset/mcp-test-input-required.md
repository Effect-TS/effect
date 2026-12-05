---
"effect": patch
---

On MCP `2026-07-28`, `McpTest.callTool` and `McpTest.getPrompt` now fail with `McpSchema.InputRequired` instead of a decoding defect when a handler pauses for input. Callers can resume by passing `inputResponses` and the unchanged `requestState`.
