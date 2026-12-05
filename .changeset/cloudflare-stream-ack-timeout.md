---
"@effect/platform-cloudflare": patch
---

Cancel non-persisted, interruptible entity streams when a chunk goes unacknowledged for 5 minutes, running the handler's finalizers. Fail client streams with `PersistenceError` when an acknowledgement returns no replies.
