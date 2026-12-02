---
"effect": patch
---

Add `McpServer.layerHttp`'s `maxSessions` option (default `10_000`, `"unbounded"` to disable eviction) to evict the least recently used idle sessions, whose ids then receive `404`. Active POSTs protect their sessions through response completion, allowing temporary overflow that later initialization trims as sessions become idle.
