---
"effect": patch
---

Fix `Sharding.reset` and `MessageStorage.clearReplies` with SQL storage keeping a streaming request's chunks, which stopped it from running again.
