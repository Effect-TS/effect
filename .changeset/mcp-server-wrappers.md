---
"effect": patch
---

`McpServer` wrappers made with object spread or `Object.create` now support global middleware, skills, and transports. Override the new `addToolSource` service member to intercept tool source registrations.
