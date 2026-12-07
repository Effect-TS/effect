---
"effect": patch
---

RPC senders using `RpcSerialization.layerSchemaBinary` now fail an oversized request or reply with `MaxBufferSizeExceeded` instead of sending a frame the peer rejects, and socket receivers log an oversized frame and close the connection, failing its pending calls. Cluster treats a reported frame-size error as terminal instead of retrying.
