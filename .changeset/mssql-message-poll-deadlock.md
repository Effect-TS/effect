---
"effect": patch
---

Fix cluster message delivery being delayed on SQL Server when `SqlMessageStorage` polls deadlock with saving a reply.
