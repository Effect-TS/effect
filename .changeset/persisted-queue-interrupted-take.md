---
"effect": patch
---

Fix the in-memory and SQL `PersistedQueue` stores never redelivering an element whose `take` was interrupted right after claiming it, and SQL takes ignoring interruption after skipping an unparsable row.
