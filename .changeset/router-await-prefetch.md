---
"effect": patch
---

Add `Router.awaitPrefetch` and `router.awaitPrefetch` to wait for declared queries and lazy page and child walks without repeating their declarations. The Command returns `"ready"` when queries settle, including failures, or `"timedOut"` when its optional timeout elapses; a timeout leaves prefetches running.
