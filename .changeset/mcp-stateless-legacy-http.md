---
"effect": minor
---

Serve legacy MCP Streamable HTTP clients without sessions through `McpServer.layerHttp({ sessionMode: "stateless" })`, so consecutive POSTs can reach different processes. `McpServer.layerHttpRequestScoped` now accepts the legacy protocol adapters and always serves them this way.
