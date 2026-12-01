---
"effect": minor
---

Add `McpServerAuth` to protect HTTP MCP servers with OAuth JWT access tokens and publish issuer discovery metadata (RFC 9728). Tools can read the verified subject, scopes, and claims through `McpServerAuth.CurrentAccess`.
