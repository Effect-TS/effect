---
"@effect/ai-openrouter": patch
---

Fix `generateObject` failing to decode OpenRouter structured output for non-OpenAI models, such as tuples from Gemini and root unions from Anthropic.
