---
"@effect/ai-openrouter": patch
---

Use the model family's `codecTransformer` in `OpenRouterLanguageModel` when decoding `generateObject` structured output responses so decoding matches the schema advertised in `response_format`.
