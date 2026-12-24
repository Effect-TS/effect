---
"effect": patch
---

Fix a fiber hanging forever when a fiber of a scope that it opened itself, such as a side of `Stream.merge`, closes the scope it is attached to.
