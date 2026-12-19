---
"@effect/ui-devtools": patch
---

Expose `panel?: boolean` on `DevTools.layer` and `DevToolsVite.plugin` (`overlay.panel`) and `inspector?: Inspector.Inspector` on `DevTools.layer` so callers can feed an external `Inspector` without mounting the overlay iframe.
