---
"@effect/ai-openai-compat": patch
---

Fix Gemini's `429 RESOURCE_EXHAUSTED` responses being reported as a non-retryable `QuotaExhaustedError` instead of a `RateLimitError` with `retryAfter`.
