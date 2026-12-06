---
"effect": patch
---

Add a `server: false` option to `Query.Service`, `Query.InfiniteService` and `Query.StreamService` that keeps a query out of server renders; the client fetches it after hydration.
