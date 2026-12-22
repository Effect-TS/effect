---
"@effect/ai-amazon-bedrock": patch
"@effect/ai-anthropic": patch
"@effect/ai-openai": patch
"@effect/ai-openai-compat": patch
"@effect/ai-openrouter": patch
---

Return malformed JSON tool arguments as raw text in `params` instead of failing the response when `toolCallValidation` is `"deferred"`.
