---
"effect": patch
"@effect/platform-cloudflare": patch
---

Update cluster entity RPC dashboard and alert filters from span names like `Cart.client.get` and `Cart.get` to `Cart/get`, and from `rpc.method = get` to `rpc.method = Cart/get`. Replace `entity.type` with `effect.cluster.entity.type` (now on both client and server spans) and `entity.id` with `effect.cluster.entity.id` (server spans).
