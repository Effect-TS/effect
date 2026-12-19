---
"effect": patch
---

Fix hydrated components showing a query the server shipped as `Initial`, or fetching it again, when they are deferred, under a Layer that is still building, or reading a `Query.layer()` provided inside the page.
