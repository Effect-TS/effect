---
"@effect/platform-node": patch
---

Fix `NodeHttpServer` requests hanging when `ws` refuses a WebSocket upgrade or the client disconnects before a `HEAD`, `Uint8Array` or `Raw` response finishes; refused upgrades now fail with a `SocketError` with reason `Open`.
