---
"effect": patch
"@effect/ai-openai": patch
"@effect/ai-openai-compat": patch
"@effect/ai-anthropic": patch
"@effect/ai-openrouter": patch
---

Fix AI provider streams dying with a defect when a response contains an SSE `retry` line. Add an `ignoreRetry` option to `Sse.makeParser` and the `Sse` decoders that skips these directives.
