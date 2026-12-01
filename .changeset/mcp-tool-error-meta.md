---
"effect": minor
---

`McpServer` now classifies `isError` tool results under `_meta["website.effect/toolError"]` as a declared `failure` (with its `_tag`), `invalidInput`, or `internal`. Decode it with `McpSchema.ToolErrorInfo`. Undeclared failures of `"return"`-mode toolkit tools are now scrubbed like in `"error"` mode.
