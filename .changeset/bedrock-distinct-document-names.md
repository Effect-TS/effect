---
"@effect/ai-amazon-bedrock": patch
---

Fix requests with several documents of the same name being rejected by Bedrock; repeated names now get a numbered suffix.
