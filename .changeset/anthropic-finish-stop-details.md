---
"@effect/ai-anthropic": patch
---

Expose Anthropic's refusal category and explanation in `metadata.anthropic.stopDetails` on finish parts from `generateText` and `streamText`. The field is `null` when Anthropic supplies no stop details.
