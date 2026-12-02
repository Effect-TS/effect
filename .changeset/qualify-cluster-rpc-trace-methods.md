---
"effect": patch
"@effect/platform-cloudflare": patch
---

Qualify cluster entity RPC spans and `rpc.method` with the entity type (for example `Cart/get` instead of `Cart.client.get`, `Cart.get`, and `get`), and record `effect.cluster.entity.type` on both client and server spans with `effect.cluster.entity.id` on server spans. Update dashboards or alerts querying the previous span names, unqualified `rpc.method`, or `entity.type` / `entity.id` attributes.
