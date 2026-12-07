---
"effect": patch
---

RPC senders using `RpcSerialization.layerSchemaBinary` now fail an oversized request or reply with `MaxBufferSizeExceeded` instead of sending a frame the peer rejects, and socket receivers log an oversized frame and close the connection, failing its pending calls. Cluster no longer retries these calls forever.
