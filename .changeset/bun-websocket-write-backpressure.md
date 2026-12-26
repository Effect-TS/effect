---
"@effect/platform-bun": patch
---

Fix `BunHttpServer` WebSocket writes succeeding after Bun drops the frame; they now wait for slow clients and fail once the socket is closed.
