---
"@effect/ai-openrouter": patch
---

Fix `OpenRouterDecisionModel` failing the whole request when OpenRouter refuses one question; `decideSettled` now reports it as `Unanswered` with reason `"Refused"`.
