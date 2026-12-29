---
"effect": patch
---

Fix `McpClient` failing a Streamable HTTP request when the server sends an SSE event of a type other than `message`, such as a heartbeat.
