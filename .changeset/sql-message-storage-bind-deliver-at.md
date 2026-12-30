---
"effect": patch
---

Bind `deliver_at` cutoff as a query parameter in PostgreSQL `SqlMessageStorage.unprocessedMessages` so polling reuses a single prepared statement instead of re-planning on every tick.
