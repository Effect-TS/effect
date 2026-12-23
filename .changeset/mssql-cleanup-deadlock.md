---
"effect": patch
---

Fix `deleteProcessed` and `clearReplies` deadlocking with message polling on SQL Server when a finished request still has a late interrupt or acknowledgement.
