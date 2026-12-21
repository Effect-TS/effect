---
"effect": patch
---

Fix a defect and a leaked reference when another fiber calls `RcRef.get` as acquisition starts, and prevent a deadlock when the acquisition closes its own owner scope.
