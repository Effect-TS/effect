---
"effect": patch
---

Fix `PersistedQueue.offer` silently losing elements with very long delays on SQLite and MySQL, and support delays over 68 years on SQL Server.
