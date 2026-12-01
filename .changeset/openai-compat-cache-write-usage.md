---
"@effect/ai-openai-compat": patch
---

Report prompt cache writes as `inputTokens.cacheWrite` and exclude them from `inputTokens.uncached` in `OpenAiLanguageModel`. When the provider omits cache writes, token usage is unchanged.
