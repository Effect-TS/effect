---
"effect": patch
---

`RpcSerialization.layerSchemaBinary` now fails an oversized RPC request or reply with `MaxBufferSizeExceeded` instead of sending it, and socket receivers log a rejected frame and close the connection, failing its pending calls. Cluster treats these frame-size errors as terminal instead of retrying.
