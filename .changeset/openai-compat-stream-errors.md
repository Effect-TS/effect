---
"@effect/ai-openai-compat": patch
---

Fix `LanguageModel.streamText` reporting a successful finish and running tool calls when the provider sends an error mid-stream.
