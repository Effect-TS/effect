---
"effect": patch
---

Fixed `SqlClient.makeWithTransaction` keeping a top-level transaction's connection when `begin` throws synchronously instead of returning an effect. The connection scope now closes on every exit of the transaction.
