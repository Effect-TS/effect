---
"effect": patch
---

Fix `ScopedCache` leaking resources of abandoned lookups, and `getOption` and `invalidateWhen` being interrupted along with another caller.
