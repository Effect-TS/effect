---
"effect": patch
---

Fix `SchemaBinary` union encoding so a value is encoded with the member that accepts it when several members share sentinel keys, and so sentinel keys inherited through the prototype select a member the same way the schema pass does.
