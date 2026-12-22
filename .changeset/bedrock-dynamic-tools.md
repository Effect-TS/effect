---
"@effect/ai-amazon-bedrock": patch
---

`AmazonBedrockLanguageModel` now sends dynamic tools, such as those from `McpClient.toolkit`, instead of rejecting them.
