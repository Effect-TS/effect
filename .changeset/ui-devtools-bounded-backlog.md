---
"effect": patch
"@effect/ui-devtools": patch
---

`MessageLog.socket` keeps its memory and the WebSocket's send buffer bounded when the DevTools server falls behind, and sends the latest state instead of every frame. `Socket.fromWebSocket` gains a `writeHighWaterMark` option, and `DevTools.layer` and `DevToolsVite.plugin` gain `maxEntryBytes`.

After a gap in its frames, from skipping or a lost connection, `MessageLog.socket` sends a new `Open` Wire frame listing what each session still has open. The DevTools server and its viewers end everything else with the new `"lost"` reason, so an instance whose `Unmounted` was lost no longer shows as mounted.
