---
"effect": patch
---

Fix MCP servers echoing rounded or substituted request ids: stdio and HTTP now answer `null`, boolean, object, array, fractional and unsafe integer ids with a `-32600` Invalid Request error.
