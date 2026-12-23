---
"effect": patch
"@effect/ai-anthropic": patch
---

Add the provider-neutral `Tool.DeferLoading` annotation, and only defer Anthropic tools when the request includes a tool search tool.
