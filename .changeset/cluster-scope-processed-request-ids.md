---
"effect": patch
---

Scope `EntityManager` `processedRequestIds` deduplication to persisted requests per `EntityId`. Non-persisted RPCs on storage-backed runners are no longer added to or rejected by `processedRequestIds`, and a completed persisted request id on one entity no longer rejects a colliding request id on another entity.
