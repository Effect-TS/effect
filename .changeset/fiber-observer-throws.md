---
"effect": patch
---

Fix an error thrown by a fiber observer or `Effect.runCallback` `onExit` leaving other waiters pending; it is now reported as an uncaught error.
