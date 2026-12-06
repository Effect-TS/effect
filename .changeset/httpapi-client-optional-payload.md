---
"effect": patch
---

Fix `HttpApiClient` payload encoding so `HttpApiSchema.NoContent` sends an empty body only when the payload is omitted.
