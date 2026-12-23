---
"@effect/platform-cloudflare": patch
"@effect/sql-sqlite-do": patch
---

Use `CloudflareCluster.layerFromPeers` and `CloudflareDurableObjectPrograms` to run isolated clusters in host-owned Durable Objects with native SQLite storage and transactions. Entity handlers can use services from their own Durable Object through the `services` option of `makeEntityRuntime`.
