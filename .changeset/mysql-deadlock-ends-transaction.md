---
"@effect/sql-mysql2": patch
---

Fix MySQL transactions losing their earlier writes but still committing after a caught deadlock, and nested transactions turning a deadlock into a defect that `Effect.retry` can't see.
