---
"effect": patch
---

Bound in-memory stateful HTTP sessions in `McpServer.layerHttp` with a `maxSessions` option (default `10_000`, `"unbounded"` to disable) that evicts least recently used idle sessions while protecting sessions with in-flight POST requests.
