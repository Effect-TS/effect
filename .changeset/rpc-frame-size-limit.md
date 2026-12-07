---
"effect": patch
---

RPC messages over the serialization frame limit now fail their own request with `MaxBufferSizeExceeded` and are logged, instead of being dropped silently or retried forever by Cluster. A connection-wide `Defect` is still written over the limit, so the peer always learns why its requests ended.

Strict JSON-RPC clients now fail every pending request when they receive an error response with a null `id`, instead of ignoring it.
