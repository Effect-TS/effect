---
"effect": patch
---

Fix `MessageRetention` cleanup and shard resets leaving prepared statements behind on MySQL until the server reaches `max_prepared_stmt_count`.
