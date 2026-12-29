---
"@effect/ui-devtools": patch
---

Fix `DevToolsVite.plugin({ port: 0 })` logging and injecting a URL with port 0 instead of the port the DevTools server listens on.
