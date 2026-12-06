---
"effect": patch
---

Add `server: false` to `Query.Service`, `Query.InfiniteService` and `Query.StreamService` to keep a query out of server renders; the client fetches it after hydration.
