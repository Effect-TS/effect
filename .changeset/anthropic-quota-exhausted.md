---
"@effect/ai-anthropic": patch
---

Report Anthropic 402 billing errors and 429 spend limit errors as non-retryable `QuotaExhaustedError` instead of `UnknownError` and `RateLimitError`, and expose Anthropic's `error.details.error_code` as `errorCode` in the error metadata.
