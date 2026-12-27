---
"@effect/ai-openai-compat": patch
---

Fix `@effect/ai-openai-compat` reporting Gemini rate limits as non-retryable quota errors, and report HTTP 402 responses as `QuotaExhaustedError`.
