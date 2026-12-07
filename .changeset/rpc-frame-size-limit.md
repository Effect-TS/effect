---
"effect": patch
---

RPC messages over the serialization frame limit now fail their own request with `MaxBufferSizeExceeded` and are logged, instead of being dropped silently or retried forever by Cluster.
