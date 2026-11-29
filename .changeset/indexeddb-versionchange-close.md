---
"@effect/platform-browser": patch
---

Close stale `IndexedDbDatabase` connections to unblock schema upgrades, and fail queries and explicit transactions on closed connections with `IndexedDbQueryError` instead of defects.
