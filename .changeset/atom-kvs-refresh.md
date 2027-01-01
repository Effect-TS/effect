---
"effect": patch
---

Refresh the underlying `KeyValueStore` read atom when refreshing `Atom.kvs`, and stop persisting `defaultValue` when reading a missing key in async mode.
