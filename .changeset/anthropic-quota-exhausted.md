---
"@effect/ai-anthropic": patch
---

Map Anthropic 402 billing errors and 429 spend limit errors to `QuotaExhaustedError`, and expose `error.details.error_code` as `errorCode` in the error metadata.
