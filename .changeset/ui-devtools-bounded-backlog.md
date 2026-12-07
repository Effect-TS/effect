---
"effect": patch
"@effect/ui-devtools": patch
---

`MessageLog.socket` keeps its memory and the WebSocket's send buffer bounded when the DevTools server falls behind, and sends the latest state instead of every frame. `Socket.fromWebSocket` gains a `writeHighWaterMark` option, and `DevTools.layer` and `DevToolsVite.plugin` gain `maxEntryBytes`.
