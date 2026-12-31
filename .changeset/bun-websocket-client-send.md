---
"effect": patch
---

Fix writes hanging on Bun's native WebSocket client when the send buffer exceeds the high-water mark. Only wait for a deferred send callback on pausable WebSocket implementations exposing a callback-capable send method.
