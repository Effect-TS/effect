---
"effect": patch
---

Fix `McpClient` failing a Streamable HTTP request whose result arrived, when the server refused the reply to its `ping`.
