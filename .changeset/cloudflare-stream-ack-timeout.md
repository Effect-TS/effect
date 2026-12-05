---
"@effect/platform-cloudflare": patch
---

Time out unacknowledged chunks on non-persisted entity streams so handlers whose callers disappear still run their finalizers and release resources.
