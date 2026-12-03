---
"@effect/platform-cloudflare": patch
---

Add a `durableObjectSqlClient` option to `CloudflareCluster.layer` and `AlchemyCloudflareCluster.make` to configure each entity's `DurableObjectSqlClient`, such as `transformResultNames` and `transformQueryNames`.
