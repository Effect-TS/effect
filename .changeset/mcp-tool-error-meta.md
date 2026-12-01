---
"effect": minor
---

`McpServer` now classifies server-generated tool error results as `failure` (with an optional tag), `invalidInput`, or `internal` in `_meta["website.effect/toolError"]`, decoded with `McpSchema.ToolErrorInfo`. Undeclared failures in `"return"` mode now produce a generic error message, as in `"error"` mode.
