---
"effect": patch
---

Fix `McpServer` wrappers made with object spread or `Object.create` failing in global middleware, skills, and transports, and add `McpServer.addToolSource` so wrappers can intercept tool sources.
