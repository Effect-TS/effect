---
"effect": patch
---

Fix hydrated components that read a query the server shipped in `~query` briefly showing it as `Initial` or fetching it again. This hit a component the server defers, a component inside a `Query.layer()` provided while the page hydrates, and a component under a Layer that is still building.
