---
"effect": patch
---

Fix MCP servers echoing rounded or substituted request ids. Over stdio and HTTP, ids that are not a string or a safe integer, such as `null`, booleans, objects, arrays, `1.5`, `1e-400` or `9007199254740993`, are now answered with a `-32600` Invalid Request error and `id: null`. Integral spellings such as `1.0` and `1e2` are accepted. In 2025-03-26 batches, these errors are part of the single batch response. Detecting fractions that `JSON.parse` rounds to an integer, such as `4503599627370496.5`, requires `JSON.parse` source text access, available in Node.js 22, Deno, Bun and current browsers.
