---
"effect": minor
---

Fix RPC and MCP stdio servers to skip lines containing only spaces or tabs and reply with `-32600 Invalid Request` for JSON values that are not JSON-RPC messages.
