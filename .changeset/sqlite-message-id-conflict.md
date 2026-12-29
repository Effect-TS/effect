---
"effect": patch
---

Fix `SqlMessageStorage` on SQLite reporting a request with a primary key as saved when another request already has its id.
