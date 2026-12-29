---
"@effect/ai-openrouter": patch
---

Keep the other answers in `decideSettled` when OpenRouter refuses a question. The refused question gets the `Refused` reason, and `decide` reports a `ContentPolicyError` naming the question.
