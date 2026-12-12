---
"effect": patch
---

Fix `RpcGroup.toLayer` type-checking in time quadratic in the number of procedures and failing with TS2589 ("Type instantiation is excessively deep") at 400 procedures. Each handler's services are now resolved against only the RPCs sharing its tag, which keeps the cost linear. The services the resulting layer requires are unchanged for concrete groups and handler records.

Code generic in the handlers that annotates a value as `RpcGroup.HandlersServices<Rpcs, H>` while producing it with a copy of the previous definition of `HandlersServices` may now fail with TS2322; such code needs to produce the `RpcGroup.HandlersServices<Rpcs, H>` type itself.
