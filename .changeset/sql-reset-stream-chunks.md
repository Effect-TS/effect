---
"effect": patch
---

Fix `Sharding.reset` and `MessageStorage.clearReplies` with SQL storage keeping the chunks of a streaming request, which then never ran again or failed on its first chunk.
