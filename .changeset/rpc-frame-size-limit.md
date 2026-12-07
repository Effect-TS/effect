---
"effect": patch
---

RPC messages over the frame size limit now fail only their own request with `MaxBufferSizeExceeded` and are logged, instead of being dropped silently or retried forever by Cluster. Strict JSON-RPC clients now fail every pending request on an error response with a null `id`.
