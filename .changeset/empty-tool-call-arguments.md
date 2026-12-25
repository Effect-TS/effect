---
"@effect/ai-openai-compat": patch
"@effect/ai-openrouter": patch
---

Fix `generateText` failing when a provider returns empty arguments for a tool call without parameters, and stop `@effect/ai-openai-compat` from running tool handlers when the provider finishes with `error`.
