---
"@effect/ai-openai-compat": patch
---

Fix streamed tool calls failing with `Tool '' not found` when a provider sends an empty tool name after the first fragment.
