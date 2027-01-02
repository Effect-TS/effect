---
"@effect/platform-bun": patch
---

Make Bun HTTP WebSocket writes wait for native backpressure to drain and report dropped or closed writes instead of silently losing frames.
