---
"effect": patch
"@effect/ai-anthropic": patch
"@effect/ai-openai": patch
"@effect/ai-openai-compat": patch
"@effect/ai-openrouter": patch
---

Fix AI provider streams dying when a response contains an SSE `retry:` line, and add an `ignoreRetry` option to the `Sse` decoders.
