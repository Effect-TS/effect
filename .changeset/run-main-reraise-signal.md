---
"@effect/platform-node-shared": patch
"@effect/platform-node": patch
"@effect/platform-bun": patch
---

Add `reraiseSignal` to `NodeRuntime.runMain` and `BunRuntime.runMain` so a parent can observe termination by `SIGINT` or `SIGTERM` when no application listener remains for that signal, and `handleSighup` so `SIGHUP` also interrupts the main fiber.
