---
"@effect/ai-openrouter": minor
---

Fix `OpenRouterDecisionModel` failing the whole request when OpenRouter refuses one question; `decideSettled` now reports it as `Unanswered` with reason `"Refused"`.

- `OpenRouterSchema.Answer` gains a `{ type: "refusal" }` variant, so exhaustive matches on `answer.type` must handle `"refusal"`.
