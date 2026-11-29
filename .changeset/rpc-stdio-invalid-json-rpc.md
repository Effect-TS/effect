---
"effect": minor
---

RPC and MCP stdio servers now skip lines that contain only spaces or tabs, and answer valid JSON that is not a JSON-RPC message with a `-32600 Invalid Request` error instead of dropping it or treating it as a response.
