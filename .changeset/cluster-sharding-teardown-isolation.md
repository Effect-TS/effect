---
"effect": patch
---

Fix `Sharding` dropping explicit cancellations of persisted requests while another `Sharding` instance in the same process shuts down.
