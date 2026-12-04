---
"@effect/platform-cloudflare": patch
---

Cancel unacknowledged non-persisted entity streams after 5 minutes so abandoned handlers run their finalizers, and fail client streams with `PersistenceError` on an empty acknowledgement reply.
