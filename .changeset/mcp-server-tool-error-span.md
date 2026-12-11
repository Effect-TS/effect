---
"effect": patch
---

End `McpServer` `tools/call` spans with a failed exit when the result has `isError: true`, and set `error.type` to the declared failure tag from `_meta["website.effect/toolError"]` or `"_OTHER"` when absent.
