---
"@effect/ai-amazon-bedrock": patch
---

Fix `AmazonBedrockLanguageModel` rejecting dynamic tools (e.g. MCP tools) in `prepareTools`: only provider-defined tools are now rejected, while user-defined and dynamic tools are encoded into the Converse `toolConfig`.
