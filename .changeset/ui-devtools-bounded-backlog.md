---
"effect": patch
"@effect/ui-devtools": patch
---

Bound `MessageLog.socket`'s replay buffer and WebSocket send backlog when the DevTools server falls behind, encode unchanged struct Model fields once, and pace socket writes to about 8 MiB/s so apps with large Models stay responsive.
