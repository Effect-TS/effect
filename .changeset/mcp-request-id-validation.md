---
"effect": patch
---

Fix MCP servers echoing rounded or substituted request ids. Over stdio and HTTP, ids that are not a string or an exact integer, such as `null`, booleans, objects, arrays, `1.5`, `1e-400` or `9007199254740993`, are now answered with a `-32600` Invalid Request error and `id: null`. In 2025-03-26 batches, these errors are part of the single batch response.
