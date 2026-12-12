---
"@effect/ui-devtools": patch
---

Expose `panel?: boolean` and an opt-in synchronous in-page inspector `bridge` (`DevTools.bridgeKey`, `DevTools.readBridge`, `DevTools.Bridge`) on `DevTools.layer` and `DevToolsVite.plugin` so browser test harnesses such as Antithesis Bombadil and Playwright can synchronously read Wire-encoded `Inspector` snapshots without mounting the overlay iframe.
