---
"effect": patch
"@effect/ui-devtools": patch
---

`MessageLog.socket` keeps its memory and the WebSocket's send buffer bounded when the DevTools server falls behind, and sends the latest state instead of every frame. `Socket.fromWebSocket` gains a `writeHighWaterMark` option, and `DevTools.layer` and `DevToolsVite.plugin` gain `maxEntryBytes`.

After a gap in its frames, from skipping or a lost connection, `MessageLog.socket` sends a new `Open` Wire frame listing what each session still has open. The DevTools server and its viewers end everything else with the new `"lost"` reason, so an instance whose `Unmounted` was lost no longer shows as mounted.

An app with a large Model stays responsive with DevTools on: `MessageLog` encodes the parts of a Model an update keeps only once, stringifies only the frames it sends, and writes at most about 8 MiB a second.
