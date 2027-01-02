---
"effect": patch
---

Collapse PostgreSQL `SqlMessageStorage.saveReply` into a single prepared atomic CTE statement instead of a five-round-trip transaction (`BEGIN`, `SELECT ... FOR UPDATE`, `UPDATE`, `INSERT`, `COMMIT`).
