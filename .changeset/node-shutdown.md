---
"@effect/platform-node": patch
---

Preserve child exit diagnostics on IPC loss, honor `Worker.CloseTimeout` and wait up to one additional second after sending a child `SIGKILL`.
