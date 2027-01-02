---
"@effect/ai-openrouter": patch
---

Report OpenRouter HTTP 402 responses for exhausted credits or an exhausted key limit as `QuotaExhaustedError` instead of `UnknownError`.
