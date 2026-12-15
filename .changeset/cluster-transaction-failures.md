---
"effect": patch
---

Recover persisted `WithTransaction` requests when beginning the transaction or saving a reply fails, instead of storing an interrupt or dropping the reply after brief storage outages. With `disableFatalDefects`, commit, rollback, and in-transaction save failures now settle or retry the request without restarting the entity.
