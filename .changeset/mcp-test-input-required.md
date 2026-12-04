---
"effect": patch
---

Fix `McpTest` clients on MCP `2026-07-28` dying when a tool or prompt pauses for input; `callTool` and `getPrompt` now fail with `McpSchema.InputRequired` and accept `inputResponses` and `requestState` to resume.
