---
"effect": patch
---

Harden NDJSON framing and JSON-RPC 2.0 validation with fatal UTF-8 per-line recovery, single-error oversized-line draining, strict `jsonrpc: "2.0"` checks, and a `maxBufferSize` option on `McpServer.layerStdio`.
